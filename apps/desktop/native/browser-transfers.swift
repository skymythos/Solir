import AppKit
import WebKit

private let filenameByteLimit = 200
private let simultaneousTransfers = 6
private let redirectLimit = 10
private let transferHistoryLimit = 80

enum TransferAction: String {
    case remove, reveal, cancel, pause, resume
}

private enum TransferStatus {
    static let choosing = "choosing"
    static let running = "running"
    static let paused = "paused"
    static let failed = "failed"
    static let complete = "complete"
    static let cancelled = "cancelled"
}

private let transferSampleInterval: Duration = .milliseconds(300)

struct DownloadRecord: Codable {
    let id: String
    let site: String
    let time: Double
    var name: String
    var status: String
    var received: Int64 = 0
    var total: Int64 = 0
    var path: String?
    var identity: String?

    func display(pausable: Bool) -> [String:Any] {
        ["id":id, "site":site, "name":name, "time":time, "status":status, "received":received, "total":total, "pausable":pausable]
    }

    static func filename(_ input: String) -> String {
        let component = (input as NSString).lastPathComponent
        let clean = component.unicodeScalars.filter { !$0.properties.isBidiControl && !CharacterSet.controlCharacters.contains($0) }
        let name = String(clean).replacingOccurrences(of: ":", with: "-").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !name.hasPrefix("."), name != "/", name.utf8.count <= filenameByteLimit else { return "download" }
        return name
    }

    static func mustPrompt(_ name: String) -> Bool {
        let suffix = (name as NSString).pathExtension.lowercased()
        return ["app","pkg","dmg","command","sh","zsh","scpt","workflow","webloc","mobileconfig","exe","msi","bat","ps1","jar","desktop","html","htm","js","svg","zip"].contains(suffix)
    }

    static func identity(_ url: URL) -> String? {
        guard let meta = try? FileManager.default.attributesOfItem(atPath: url.path),
              meta[.type] as? FileAttributeType == .typeRegular, let inode = meta[.systemFileNumber] as? NSNumber,
              let disk = meta[.systemNumber] as? NSNumber else { return nil }
        return "\(disk)-\(inode)"
    }
}

enum DownloadDisposition {
    case deny
    case ask
    case automatic
}

extension BrowserRules {
    func downloadDisposition(from source: URL, to target: URL, name: String) -> DownloadDisposition {
        guard let origin = Self.origin(source), decision("download", at: source) != "block" else { return .deny }
        if target.scheme == "blob" {
            let embedded = URL(string: String(target.absoluteString.dropFirst(5)))
            guard Self.origin(embedded) == origin else { return .deny }
            return .ask
        }
        guard let destination = Self.origin(target), decision("download", at: target) != "block" else { return .deny }
        guard !askLocation, origin == destination, decision("download", at: source) == "allow",
              !DownloadRecord.mustPrompt(name) else { return .ask }
        return .automatic
    }
}

@MainActor
final class BrowserTransfers {
    private let store: UserDefaults
    private var finished: [DownloadRecord]
    private var jobs: [BrowserTransfer] = []
    var changed: (() -> Void)?
    var records: [[String:Any]] {
        jobs.map { $0.record.display(pausable: $0.download.progress.isPausable) } + finished.map { $0.display(pausable: false) }
    }

    init(store: UserDefaults) {
        self.store = store
        finished = store.data(forKey: "history").flatMap { try? JSONDecoder().decode([DownloadRecord].self, from: $0) } ?? []
    }

    func start(_ download: WKDownload, from page: BrowserAccess) {
        let frame = download.originatingFrame
        guard download.isUserInitiated, frame.isMainFrame, download.webView === page.view,
              let source = frame.request.url, let site = BrowserRules.origin(source),
              site == BrowserRules.origin(page.view?.url), page.user(source), jobs.count < simultaneousTransfers else {
            download.cancel(nil)
            page.fail("denied")
            return
        }
        let task = BrowserTransfer(download, page: page, source: source, site: site)
        guard task.admits(download.originalRequest?.url) else {
            download.cancel(nil)
            page.fail("denied")
            return
        }
        jobs.insert(task, at: 0)
        download.delegate = task
        changed?()
    }

    func stop(_ page: BrowserAccess) {
        for job in jobs where job.page === page { job.cancel() }
    }

    func recheck() {
        for job in jobs where !job.admits(job.target) { job.cancel() }
    }

    func finish(_ job: BrowserTransfer) {
        guard let index = jobs.firstIndex(where: { $0 === job }) else { return }
        jobs.remove(at: index)
        finished.insert(job.record, at: 0)
        persist()
    }

    func clearFinished() {
        finished.removeAll()
        persist()
    }

    func control(id: String, action rawAction: String, page: BrowserAccess) {
        guard let action = TransferAction(rawValue: rawAction) else { return page.fail("missing") }
        if let job = jobs.first(where: { $0.record.id == id }) {
            job.control(action)
            return
        }
        guard let item = finished.first(where: { $0.id == id }) else { return page.fail("missing") }
        if action == .remove {
            finished.removeAll { $0.id == id }
            persist()
            return
        }
        guard action == .reveal, let path = item.path, let identity = item.identity else { return page.fail("missing") }
        let url = URL(fileURLWithPath: path)
        guard DownloadRecord.identity(url) == identity else { return page.fail("missing") }
        NSWorkspace.shared.activateFileViewerSelecting([url])
    }

    private func persist() {
        finished = Array(finished.prefix(transferHistoryLimit))
        if let data = try? JSONEncoder().encode(finished) { store.set(data, forKey: "history") }
        changed?()
    }
}

@MainActor
final class BrowserTransfer: NSObject, WKDownloadDelegate {
    let download: WKDownload
    weak var page: BrowserAccess?
    weak var owner: BrowserTransfers?
    private let source: URL
    private var redirects = 0
    private var progress: NSKeyValueObservation?
    private var tick: Task<Void,Never>?
    private var completion: ((URL?) -> Void)?
    private var panel: NSSavePanel?
    private var stage: BrowserDestination?
    private var ended = false
    private(set) var target: URL?
    var record: DownloadRecord

    init(_ download: WKDownload, page: BrowserAccess, source: URL, site: String) {
        self.download = download
        self.page = page
        self.source = source
        owner = page.profile.downloads
        target = download.originalRequest?.url
        record = DownloadRecord(id: UUID().uuidString, site: site, time: Date().timeIntervalSince1970 * 1000, name: "download", status: TransferStatus.choosing)
    }

    private func disposition(_ url: URL?, name: String) -> DownloadDisposition {
        guard !ended, let page, page.user(source), let url, url.scheme == "blob" || page.user(url) else { return .deny }
        return page.profile.rules.downloadDisposition(from: source, to: url, name: name)
    }

    func admits(_ url: URL?) -> Bool {
        disposition(url, name: record.name) != .deny
    }

    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
        redirects += 1
        guard redirects <= redirectLimit, admits(request.url) else {
            decisionHandler(.cancel)
            end(TransferStatus.cancelled)
            return
        }
        target = request.url
        decisionHandler(.allow)
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        guard let page, let final = response.url, BrowserRules.origin(page.view?.url) == record.site else {
            completionHandler(nil)
            return end(TransferStatus.cancelled)
        }
        target = final
        record.name = DownloadRecord.filename(suggestedFilename)
        record.total = max(0, response.expectedContentLength)
        completion = completionHandler
        switch disposition(final, name: record.name) {
        case .deny: end(TransferStatus.cancelled)
        case .ask: prompt(page)
        case .automatic: prepare(page.profile.folder.appendingPathComponent(record.name))
        }
    }

    private func prompt(_ page: BrowserAccess) {
        guard let window = page.windowReady else { return cancel() }
        let picker = NSSavePanel()
        panel = picker
        picker.directoryURL = page.profile.folder
        picker.nameFieldStringValue = record.name
        picker.canCreateDirectories = true
        picker.message = record.site
        picker.beginSheetModal(for: window) { [weak self] result in
            guard let self, !self.ended else { return }
            self.panel = nil
            guard result == .OK, let url = picker.url,
                  BrowserRules.origin(self.page?.view?.url) == self.record.site else { return self.cancel() }
            self.prepare(url)
        }
    }

    private func prepare(_ url: URL) {
        guard admits(target), url.isFileURL, let page else { return cancel() }
        do {
            stage = try BrowserDestination(chosen: url)
        } catch {
            page.fail("directory")
            return end(TransferStatus.failed)
        }
        record.name = url.lastPathComponent
        record.status = TransferStatus.running
        progress = download.progress.observe(\.completedUnitCount) { [weak self] _, _ in
            DispatchQueue.main.async { self?.scheduleProgress() }
        }
        let ready = completion
        completion = nil
        ready?(stage?.partial)
        owner?.changed?()
    }

    private func scheduleProgress() {
        guard tick == nil, !ended else { return }
        tick = Task { [weak self] in
            try? await Task.sleep(for: transferSampleInterval)
            guard !Task.isCancelled, let self, !self.ended else { return }
            self.tick = nil
            self.record.received = max(0, self.download.progress.completedUnitCount)
            self.record.total = max(self.record.total, self.download.progress.totalUnitCount)
            self.owner?.changed?()
        }
    }

    func control(_ action: TransferAction) {
        if action == .cancel { return cancel() }
        guard download.progress.isPausable, admits(target) else { return }
        switch action {
        case .pause where record.status == TransferStatus.running:
            download.progress.pause()
            record.status = TransferStatus.paused
        case .resume where record.status == TransferStatus.paused:
            download.progress.resume()
            record.status = TransferStatus.running
        default: return
        }
        owner?.changed?()
    }

    func cancel() {
        guard !ended else { return }
        download.delegate = nil
        if completion == nil { download.cancel(nil) }
        end(TransferStatus.cancelled)
    }

    private func end(_ status: String) {
        guard !ended else { return }
        ended = true
        download.delegate = nil
        tick?.cancel()
        tick = nil
        progress?.invalidate()
        progress = nil
        if let panel { panel.sheetParent?.endSheet(panel, returnCode: .cancel) }
        panel = nil
        completion?(nil)
        completion = nil
        record.status = status
        if let stage, !stage.discard() { page?.fail("directory") }
        stage = nil
        owner?.finish(self)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        end(TransferStatus.failed)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard admits(target), let stage else { return end(TransferStatus.failed) }
        do {
            let final = try stage.publish()
            record.path = final.path
            record.identity = DownloadRecord.identity(final)
            record.name = final.lastPathComponent
            let size = try? final.resourceValues(forKeys: [.fileSizeKey]).fileSize
            record.received = Int64(size ?? 0)
            record.total = record.received
            end(TransferStatus.complete)
        } catch { end(TransferStatus.failed) }
    }
}
