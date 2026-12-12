import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// Native AppKit NSTextView with IME-safe Return handling (`hasMarkedText()` check),
/// Return-to-send / Shift+Return-to-newline, placeholder rendering, and dynamic auto-sizing height.
struct SolirNativeComposerTextView: NSViewRepresentable {
    @Binding var text: String
    @Binding var measuredHeight: CGFloat
    var placeholder: String
    var focusNonce: Int = 0
    var onSubmit: () -> Void
    var onSpecialKey: ((UInt16) -> Bool)? = nil
    var onPasteFiles: (([URL]) -> Void)? = nil
    var onPasteImageData: ((String, Data) -> Void)? = nil

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeNSView(context: Context) -> NSScrollView {
        let scrollView = NSScrollView()
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.drawsBackground = false
        scrollView.borderType = .noBorder

        let textView = SolirSubmitTextView()
        textView.delegate = context.coordinator
        textView.onSubmit = { context.coordinator.submit() }
        textView.onSpecialKey = { keyCode in context.coordinator.handleSpecialKey(keyCode) }
        textView.onPasteFiles = { urls in context.coordinator.handlePasteFiles(urls) }
        textView.onPasteImageData = { name, data in
            context.coordinator.handlePasteImageData(filename: name, data: data)
        }
        if textView.placeholderString != placeholder {
            textView.placeholderString = placeholder
            textView.needsDisplay = true
        }
        textView.drawsBackground = false
        textView.isRichText = false
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.font = NSFont.systemFont(ofSize: 14, weight: .regular)
        textView.textColor = .labelColor
        textView.insertionPointColor = .labelColor
        textView.textContainerInset = NSSize(width: 2, height: 6)
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.textContainer?.widthTracksTextView = true
        textView.textContainer?.lineFragmentPadding = 2

        scrollView.documentView = textView
        return scrollView
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let textView = scrollView.documentView as? SolirSubmitTextView else { return }
        if textView.string != text {
            textView.string = text
            textView.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
            textView.needsDisplay = true
        }
        if textView.placeholderString != placeholder {
            textView.placeholderString = placeholder
            textView.needsDisplay = true
        }
        if focusNonce > 0, context.coordinator.lastFocusNonce != focusNonce {
            context.coordinator.lastFocusNonce = focusNonce
            Task { @MainActor in
                textView.window?.makeFirstResponder(textView)
            }
        }
        context.coordinator.recalculateHeight(for: textView)
    }

    @MainActor
    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: SolirNativeComposerTextView
        var lastFocusNonce: Int = 0

        init(parent: SolirNativeComposerTextView) {
            self.parent = parent
        }

        func textDidChange(_ notification: Notification) {
            guard let textView = notification.object as? SolirSubmitTextView else { return }
            parent.text = textView.string
            textView.needsDisplay = true
            recalculateHeight(for: textView)
        }

        func submit() {
            parent.onSubmit()
        }

        func handleSpecialKey(_ keyCode: UInt16) -> Bool {
            parent.onSpecialKey?(keyCode) ?? false
        }

        func handlePasteFiles(_ urls: [URL]) {
            parent.onPasteFiles?(urls)
        }

        func handlePasteImageData(filename: String, data: Data) {
            parent.onPasteImageData?(filename, data)
        }

        func recalculateHeight(for textView: NSTextView) {
            guard let layoutManager = textView.layoutManager,
                  let container = textView.textContainer else { return }
            layoutManager.ensureLayout(for: container)
            let used = layoutManager.usedRect(for: container).height + 16
            let clamped = min(max(used, 42), 144)
            if abs(parent.measuredHeight - clamped) > 1 {
                Task { @MainActor [weak self] in
                    self?.parent.measuredHeight = clamped
                }
            }
        }
    }
}

final class SolirSubmitTextView: NSTextView {
    var onSubmit: (() -> Void)?
    var onSpecialKey: ((UInt16) -> Bool)?
    var onPasteFiles: (([URL]) -> Void)?
    var onPasteImageData: ((String, Data) -> Void)?
    var placeholderString: String = ""

    override func paste(_ sender: Any?) {
        if handleClipboardAttachmentPaste() {
            return
        }
        super.paste(sender)
    }

    override func pasteAsPlainText(_ sender: Any?) {
        if handleClipboardAttachmentPaste() {
            return
        }
        super.pasteAsPlainText(sender)
    }

    private func handleClipboardAttachmentPaste() -> Bool {
        let validFiles = SolirHostClipboardBridge.readPastedFiles()
        if !validFiles.isEmpty {
            onPasteFiles?(validFiles)
            return true
        }
        guard let (filename, imageData) = SolirHostClipboardBridge.readPastedImage() else {
            return false
        }
        onPasteImageData?(filename, imageData)
        return true
    }

    override func keyDown(with event: NSEvent) {
        if !hasMarkedText(), let onSpecialKey, onSpecialKey(event.keyCode) {
            return
        }
        let isReturn = event.keyCode == 36 || event.keyCode == 76
        let hasShift = event.modifierFlags.contains(.shift)
        // IME-safe: never submit while composing CJK candidates (`hasMarkedText()`).
        if isReturn && !hasShift && !hasMarkedText() {
            onSubmit?()
            return
        }
        super.keyDown(with: event)
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        if string.isEmpty && !placeholderString.isEmpty {
            let attrs: [NSAttributedString.Key: Any] = [
                .font: font ?? NSFont.systemFont(ofSize: 14),
                .foregroundColor: NSColor.tertiaryLabelColor,
            ]
            let inset = textContainerInset
            let rect = NSRect(
                x: inset.width + (textContainer?.lineFragmentPadding ?? 2),
                y: inset.height,
                width: max(0, bounds.width - inset.width * 2 - 8),
                height: max(20, bounds.height - inset.height * 2)
            )
            (placeholderString as NSString).draw(in: rect, withAttributes: attrs)
        }
    }
}

/// Registered Native macOS 27 Liquid Glass Composer Dock (`solir.composer`, mPaaS region component).
/// Dispatches `chat.send`, `nav.setCli`, `nav.setModel`, `nav.setEffort`, and attachment intents into `@solir/stave`.
struct SolirNativeComposerDock: View {
    let registry: SolirNativeComponentRegistry
    var onDockHeightChanged: ((CGFloat) -> Void)? = nil
    @State private var draft = ""
    @State private var editorHeight: CGFloat = 42
    @State private var showTelemetry = false
    @State private var showEngineModelPopover = false
    @State private var showProjectSwitcher = false
    @State private var showBranchPopover = false
    @State private var projectFilter = ""
    @State private var slashDismissedForDraft: String? = nil
    @State private var slashSelectedIndex = 0
    @State private var isUploadingAttachment = false
    @State private var uploadErrorMessage: String?
    @State private var isDropTargeted = false
    @State private var showContextUsagePopover = false
    @Environment(\.colorScheme) private var colorScheme

    private let fallbackCliOptions: [(id: String, short: String, label: String)] = [
        ("claude", "Claude", "Claude Code"),
        ("codex", "Codex", "Codex CLI"),
        ("agy", "AGY", "Antigravity CLI"),
        ("qwen", "Qwen", "Qwen Code"),
        ("gemini", "Gemini", "Gemini CLI"),
        ("dsh", "DeepSeek", "DeepSeek Harness"),
    ]

    private var activeCLI: SolirCLIProjection? {
        registry.projection.clis.first(where: { $0.id == registry.projection.selectedCli })
    }

    private var activeEngineShortLabel: String {
        if let fallback = fallbackCliOptions.first(where: { $0.id == registry.projection.selectedCli }) {
            return fallback.short
        }
        return activeCLI?.name ?? registry.projection.selectedCli
    }

    private var activeCLIModels: [String] {
        activeCLI?.models ?? []
    }

    private var activeDefaultModel: String {
        if let def = activeCLI?.defaultModel, !def.isEmpty { return def }
        return activeCLIModels.first ?? registry.t("Default", "默认")
    }

    private var activeModelDisplayLabel: String {
        let sel = registry.projection.selectedModel
        if !sel.isEmpty && (activeCLIModels.isEmpty || activeCLIModels.contains(sel)) {
            return sel
        }
        return activeDefaultModel
    }

    private var isCliLocked: Bool {
        registry.projection.cliLocked ?? false
    }

    private var activeEffortLevels: [String] {
        guard let cli = activeCLI else { return [] }
        if let perModel = cli.modelEffortLevels[activeModelDisplayLabel] {
            return perModel
        }
        return cli.effortLevels
    }

    private var activeDefaultEffort: String {
        guard let def = activeCLI?.defaultEffort, !def.isEmpty, activeEffortLevels.contains(def) else {
            return ""
        }
        return def
    }

    private var activeEffortDisplayLabel: String {
        let sel = registry.projection.selectedEffort
        if !sel.isEmpty && activeEffortLevels.contains(sel) {
            return SolirL10n.effortTick(sel, isZh: registry.isZh)
        }
        if !activeDefaultEffort.isEmpty {
            return SolirL10n.effortTick(activeDefaultEffort, isZh: registry.isZh)
        }
        return registry.t("default", "默认")
    }

    private var isDarkNow: Bool {
        if registry.projection.themePreference == .dark { return true }
        if registry.projection.themePreference == .light { return false }
        return colorScheme == .dark
    }

    private var isCustomEffortSelected: Bool {
        let sel = registry.projection.selectedEffort
        return !sel.isEmpty && activeEffortLevels.contains(sel)
    }

    private var canSend: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !registry.projection.isStreaming
    }

    private var composerTint: Color {
        colorScheme == .dark
            ? Color(red: 26 / 255, green: 26 / 255, blue: 28 / 255).opacity(0.68)
            : Color(red: 251 / 255, green: 248 / 255, blue: 243 / 255).opacity(0.80)
    }

    private var innerCardBg: Color {
        colorScheme == .dark
            ? Color.black.opacity(0.28)
            : Color.white.opacity(0.56)
    }

    private var innerCardBorder: Color {
        colorScheme == .dark
            ? Color.white.opacity(0.10)
            : Color.black.opacity(0.08)
    }

    private var activeProject: SolirProjectProjection? {
        guard let activeId = registry.projection.activeProjectId, !activeId.isEmpty else {
            return nil
        }
        return registry.projection.projects.first(where: { $0.id == activeId })
    }

    private var activeSession: SolirSessionProjection? {
        guard !registry.projection.activeSessionId.isEmpty else {
            return nil
        }
        return registry.projection.sessions.first(where: { $0.id == registry.projection.activeSessionId })
    }

    private func activeBranchDisplay(for project: SolirProjectProjection) -> String {
        if let sessBranch = activeSession?.branch, !sessBranch.isEmpty {
            return sessBranch
        }
        return project.branch
    }

    private func projectDirs(for project: SolirProjectProjection) -> [String] {
        if let dirs = project.dirs, !dirs.isEmpty {
            return dirs
        }
        return [project.dir]
    }

    private func abbreviatedPath(_ path: String) -> String {
        let home = NSHomeDirectory()
        if path == home { return "~" }
        if path.hasPrefix(home + "/") {
            return "~" + path.dropFirst(home.count)
        }
        return path
    }

    private var sendActiveBg: Color {
        colorScheme == .dark
            ? Color(red: 244 / 255, green: 244 / 255, blue: 245 / 255)
            : Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255)
    }

    private var sendActiveFg: Color {
        colorScheme == .dark
            ? Color(red: 13 / 255, green: 13 / 255, blue: 14 / 255)
            : Color(red: 250 / 255, green: 247 / 255, blue: 242 / 255)
    }

    private var activeSlashQuery: String? {
        if let q = SolirSlashQueryParser.extractTrailingQuery(from: draft),
           slashDismissedForDraft != draft {
            return q
        }
        return nil
    }

    private var slashItems: [SolirSlashItem] {
        guard let q = activeSlashQuery else { return [] }
        return SolirSlashQueryParser.filteredItems(
            query: q,
            skills: registry.projection.skills ?? [],
            mcps: registry.projection.mcpServers ?? []
        )
    }

    private var isSlashPickerVisible: Bool {
        activeSlashQuery != nil
    }

    private func selectSlashItem(_ item: SolirSlashItem) {
        if SolirSlashQueryParser.extractTrailingQuery(from: draft) != nil {
            draft = SolirSlashQueryParser.stripTrailingSlashToken(from: draft)
        }
        slashDismissedForDraft = nil
        slashSelectedIndex = 0
        switch item {
        case .skill(let skill):
            registry.dispatchIntent(["kind": "composer.toggleSkill", "name": skill.name])
        case .mcp(let mcp):
            registry.dispatchIntent(["kind": "composer.toggleMcp", "name": mcp.name])
        }
    }

    private func handleSlashSpecialKey(_ keyCode: UInt16) -> Bool {
        if !isSlashPickerVisible {
            if keyCode == 53,
               draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               registry.projection.composerQuote != nil {
                registry.dispatchIntent(["kind": "composer.clearQuote"])
                return true
            }
            return false
        }
        let count = slashItems.count
        switch keyCode {
        case 53: // Escape
            slashDismissedForDraft = draft
            return true
        case 125: // Down arrow
            if count > 0 {
                slashSelectedIndex = (slashSelectedIndex + 1) % count
            }
            return true
        case 126: // Up arrow
            if count > 0 {
                slashSelectedIndex = (slashSelectedIndex - 1 + count) % count
            }
            return true
        case 36, 76, 48: // Return / Keypad Enter / Tab
            if count > 0 {
                let clamped = min(max(slashSelectedIndex, 0), count - 1)
                selectSlashItem(slashItems[clamped])
                return true
            }
            return false
        default:
            return false
        }
    }

    private func applyPendingDraftSeed() {
        guard let seed = registry.consumePendingDraftSeed() else { return }
        draft = seed
        slashDismissedForDraft = nil
    }

    private func submitPrompt() {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !registry.projection.isStreaming else { return }
        draft = ""
        slashDismissedForDraft = nil
        editorHeight = 42
        let sessionId = registry.projection.activeSessionId.isEmpty
            ? "sess-\(Int(Date().timeIntervalSince1970 * 1000))-\(UUID().uuidString.prefix(4).lowercased())"
            : registry.projection.activeSessionId
        let idempotencyKey = "mac-\(Int(Date().timeIntervalSince1970 * 1000))-\(UUID().uuidString.prefix(6))"
        registry.dispatchIntent([
            "kind": "chat.send",
            "sessionId": sessionId,
            "prompt": trimmed,
            "cli": registry.projection.selectedCli,
            "model": registry.projection.selectedModel,
            "effort": registry.projection.selectedEffort,
            "attachments": registry.projection.composerAttachments,
            "mountedSkills": registry.projection.composerMountedSkills,
            "mountedMcps": registry.projection.composerMountedMcps,
            "idempotencyKey": idempotencyKey,
        ])
    }

    private func pickAndUploadAttachments() {
        let panel = NSOpenPanel()
        panel.title = registry.t("Select files to attach (inputs/)", "选择要上传到 inputs/ 的附件")
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        guard panel.runModal() == .OK, !panel.urls.isEmpty else { return }
        let urls = panel.urls
        handleDroppedOrPastedURLs(urls)
    }

    private func handleDroppedOrPastedURLs(_ urls: [URL]) {
        let validFiles = urls.filter { url in
            var isDir: ObjCBool = false
            return FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) && !isDir.boolValue
        }
        guard !validFiles.isEmpty else { return }
        uploadErrorMessage = nil
        isUploadingAttachment = true
        Task {
            await uploadFiles(urls: validFiles)
            await MainActor.run {
                isUploadingAttachment = false
            }
        }
    }

    private func uploadImageData(filename: String, data: Data) {
        uploadErrorMessage = nil
        isUploadingAttachment = true
        let encoded = data.base64EncodedString()
        registry.dispatchIntent([
            "kind": "composer.uploadAttachment",
            "filename": filename,
            "contentBase64": encoded,
        ])
        isUploadingAttachment = false
    }

    private func handleFileDrop(_ providers: [NSItemProvider]) -> Bool {
        var accepted = false
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            accepted = true
            provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                let rawString: String?
                if let url = item as? URL {
                    rawString = url.absoluteString
                } else if let data = item as? Data {
                    rawString = String(data: data, encoding: .utf8)
                } else {
                    rawString = nil
                }
                guard let rawString, let url = URL(string: rawString), url.isFileURL else { return }
                Task { @MainActor in
                    handleDroppedOrPastedURLs([url])
                }
            }
        }
        return accepted
    }

    private func attachmentThumbnail(for path: String) -> NSImage? {
        let ext = URL(fileURLWithPath: path).pathExtension.lowercased()
        let imageExts: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff", "heic"]
        guard imageExts.contains(ext) else { return nil }
        return NSImage(contentsOfFile: path)
    }

    private func uploadFiles(urls: [URL]) async {
        for url in urls {
            do {
                let data = try Data(contentsOf: url)
                let filename = url.lastPathComponent
                let encoded = data.base64EncodedString()
                await MainActor.run {
                    registry.dispatchIntent([
                        "kind": "composer.uploadAttachment",
                        "filename": filename,
                        "contentBase64": encoded,
                    ])
                }
            } catch {
                await MainActor.run {
                    uploadErrorMessage = error.localizedDescription
                }
            }
        }
    }

    private var hasMountedCapabilities: Bool {
        !registry.projection.composerAttachments.isEmpty
            || !registry.projection.composerMountedSkills.isEmpty
            || !registry.projection.composerMountedMcps.isEmpty
    }

    var body: some View {
        let outerShape = RoundedRectangle(cornerRadius: 22, style: .continuous)
        let innerShape = RoundedRectangle(cornerRadius: 17, style: .continuous)

        VStack(alignment: .leading, spacing: 8) {
            if let slashQuery = activeSlashQuery {
                SolirSlashPickerView(
                    registry: registry,
                    query: slashQuery,
                    items: slashItems,
                    selectedIndex: $slashSelectedIndex,
                    accentColor: sendActiveBg,
                    onSelect: selectSlashItem,
                    onDismiss: {
                        slashDismissedForDraft = draft
                    }
                )
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            VStack(spacing: 4) {
                topContextSwitcherBar

                VStack(spacing: 8) {
                    if let quote = registry.projection.composerQuote {
                        composerQuoteBar(quote)
                    }

                    if hasMountedCapabilities {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(registry.projection.composerMountedSkills, id: \.self) { skill in
                                    mountedPill(icon: "sparkles", text: skill) {
                                        registry.dispatchIntent(["kind": "composer.toggleSkill", "name": skill])
                                    }
                                }
                                ForEach(registry.projection.composerMountedMcps, id: \.self) { mcp in
                                    mountedPill(icon: "puzzlepiece.extension", text: mcp) {
                                        registry.dispatchIntent(["kind": "composer.toggleMcp", "name": mcp])
                                    }
                                }
                                ForEach(registry.projection.composerAttachments, id: \.self) { path in
                                    let filename = URL(fileURLWithPath: path).lastPathComponent
                                    if let preview = attachmentThumbnail(for: path) {
                                        imageAttachmentThumb(image: preview, filename: filename, path: path) {
                                            registry.dispatchIntent(["kind": "composer.removeAttachment", "path": path])
                                        }
                                    } else {
                                        mountedPill(icon: "paperclip", text: filename) {
                                            registry.dispatchIntent(["kind": "composer.removeAttachment", "path": path])
                                        }
                                        .help(path)
                                    }
                                }
                            }
                        }
                    }

                if let uploadErrorMessage {
                    HStack(spacing: 6) {
                        Image(systemName: "exclamationmark.triangle")
                            .font(.system(size: 11))
                            .foregroundStyle(.red)
                        Text(uploadErrorMessage)
                            .font(.system(size: 11))
                            .foregroundStyle(.red)
                            .lineLimit(1)
                        Spacer()
                        Button {
                            self.uploadErrorMessage = nil
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 10))
                                .foregroundStyle(.secondary)
                        }
                        .buttonStyle(.plain)
                    }
                }

                SolirNativeComposerTextView(
                    text: $draft,
                    measuredHeight: $editorHeight,
                    placeholder: registry.t(
                        "Ask Solir to run an engineering task, review diffs, or type / to mount Skill or MCP...",
                        "向 Solir 下达工程任务，或输入 / 选择 Skill 与 MCP…"
                    ),
                    focusNonce: registry.projection.composerQuote?.nonce ?? 0,
                    onSubmit: submitPrompt,
                    onSpecialKey: handleSlashSpecialKey,
                    onPasteFiles: handleDroppedOrPastedURLs,
                    onPasteImageData: uploadImageData
                )
                .frame(height: editorHeight)
                .onChange(of: draft) { _, newDraft in
                    slashSelectedIndex = 0
                    if newDraft.isEmpty {
                        slashDismissedForDraft = nil
                    }
                }
                .onAppear {
                    applyPendingDraftSeed()
                }
                .onChange(of: registry.projection.composerDraftNonce) { _, _ in
                    applyPendingDraftSeed()
                }

                HStack(spacing: 8) {
                    // File Upload Trigger (inputs/)
                    Button(action: pickAndUploadAttachments) {
                        Group {
                            if isUploadingAttachment {
                                ProgressView()
                                    .controlSize(.small)
                            } else {
                                Image(systemName: "paperclip")
                                    .font(.system(size: 12, weight: .medium))
                            }
                        }
                        .foregroundStyle(registry.projection.composerAttachments.isEmpty ? Color.secondary : sendActiveBg)
                        .frame(width: 28, height: 28)
                        .background(Color.primary.opacity(0.05), in: Circle())
                        .overlay(Circle().stroke(Color.primary.opacity(0.10), lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .disabled(isUploadingAttachment)
                    .help(registry.t("Attach file to inputs/", "上传附件到 inputs/"))

                    // Unified Engine · Model · Effort Capsule & Popover
                    Button {
                        showEngineModelPopover.toggle()
                    } label: {
                        HStack(spacing: 5) {
                            Image(nsImage: BrandIconRenderer.cliIcon(
                                for: registry.projection.selectedCli,
                                size: 14,
                                isDark: isDarkNow
                            ))
                            .interpolation(.high)
                            .frame(width: 14, height: 14)
                            Text(activeEngineShortLabel)
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(.primary)
                            if !activeCLIModels.isEmpty || !activeDefaultModel.isEmpty {
                                Text("·")
                                    .foregroundStyle(.tertiary)
                                Text(activeModelDisplayLabel)
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                    .frame(maxWidth: 165)
                            }
                            if !activeEffortLevels.isEmpty {
                                Text("·")
                                    .foregroundStyle(.tertiary)
                                Text(activeEffortDisplayLabel)
                                    .font(.system(size: 11.5, weight: isCustomEffortSelected ? .semibold : .medium))
                                    .foregroundStyle(isCustomEffortSelected ? sendActiveBg : .secondary)
                            }
                            Image(systemName: "chevron.down")
                                .font(.system(size: 9, weight: .semibold))
                                .foregroundStyle(.tertiary)
                        }
                        .padding(.horizontal, 10)
                        .frame(height: 28)
                        .background(Color.primary.opacity(0.06), in: Capsule())
                        .overlay(Capsule().stroke(Color.primary.opacity(0.10), lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .fixedSize(horizontal: true, vertical: false)
                    .overlay(alignment: .leading) {
                        Color.clear
                            .frame(width: 68, height: 28)
                            .allowsHitTesting(false)
                            .popover(isPresented: $showEngineModelPopover, arrowEdge: .top) {
                                unifiedEngineModelPopover
                            }
                    }
                    .help(registry.t("Select CLI engine, model, and reasoning effort", "切换 CLI 引擎、模型与思考深度"))

                    Spacer(minLength: 8)

                    contextUsageBadgeButton

                    if registry.projection.isStreaming {
                        Button {
                            registry.dispatchIntent(["kind": "chat.stop"])
                        } label: {
                            Image(systemName: "stop.fill")
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundStyle(Color.white)
                                .frame(width: 32, height: 32)
                                .background(Color.red.opacity(0.9), in: Circle())
                        }
                        .buttonStyle(.plain)
                        .help(registry.t("Stop generating", "停止生成"))
                    } else {
                        Button(action: submitPrompt) {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(canSend ? sendActiveFg : Color.secondary)
                                .frame(width: 32, height: 32)
                                .background(
                                    canSend ? sendActiveBg : Color.primary.opacity(0.08),
                                    in: Circle()
                                )
                        }
                        .buttonStyle(.plain)
                        .disabled(!canSend)
                        .help(registry.t("Send prompt (Return)", "发送指令 (Return)"))
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(innerCardBg, in: innerShape)
            .overlay(innerShape.stroke(innerCardBorder, lineWidth: 1))
            }
            .padding(5)
            .frame(maxWidth: 700)
            .clipShape(outerShape)
            .glassEffect(.regular.interactive().tint(composerTint), in: outerShape)
            .overlay(
                outerShape.stroke(
                    isDropTargeted ? sendActiveBg.opacity(0.85) : Color.clear,
                    lineWidth: 2
                )
            )
            .shadow(color: .black.opacity(colorScheme == .dark ? 0.32 : 0.10), radius: 18, y: 6)
            .onDrop(of: [.fileURL], isTargeted: $isDropTargeted) { providers in
                handleFileDrop(providers)
            }
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.size.height
            } action: { nextHeight in
                onDockHeightChanged?(nextHeight)
            }
        }
        .frame(maxWidth: 700)
        .animation(.easeOut(duration: 0.15), value: isSlashPickerVisible)
    }

    private func formatCompactTokens(_ count: Int) -> String {
        if count >= 1_000_000 {
            let val = Double(count) / 1_000_000.0
            return abs(val.rounded() - val) < 0.05
                ? "\(Int(val.rounded()))M"
                : String(format: "%.1fM", val)
        }
        if count >= 1_000 {
            let val = Double(count) / 1_000.0
            return val >= 100 || abs(val.rounded() - val) < 0.05
                ? "\(Int(val.rounded()))k"
                : String(format: "%.1fk", val)
        }
        return "\(count)"
    }

    private var activeContextUsage: (
        cli: String,
        model: String,
        input: Int,
        cached: Int,
        output: Int,
        used: Int,
        window: Int,
        source: String,
        fraction: Double,
        percent: Int
    ) {
        let proj = registry.projection.contextUsage
        let window = max(1, proj?.contextWindow ?? 200_000)
        let used = max(0, proj?.usedTokens ?? 0)
        let fraction = min(1.0, Double(used) / Double(window))
        let pct = Int(round(fraction * 100.0))
        return (
            cli: proj?.cli ?? registry.projection.selectedCli,
            model: (proj?.model.isEmpty == false ? proj?.model : activeModelDisplayLabel) ?? activeModelDisplayLabel,
            input: max(0, proj?.inputTokens ?? 0),
            cached: max(0, proj?.cachedTokens ?? 0),
            output: max(0, proj?.outputTokens ?? 0),
            used: used,
            window: window,
            source: proj?.source ?? "estimated",
            fraction: fraction,
            percent: pct
        )
    }

    private func contextToneColor(fraction: Double) -> Color {
        if fraction >= 0.90 { return .red }
        if fraction >= 0.70 { return .orange }
        return sendActiveBg
    }

    private var contextUsageBadgeButton: some View {
        let info = activeContextUsage
        let ringColor = contextToneColor(fraction: info.fraction)
        return Button {
            showContextUsagePopover.toggle()
        } label: {
            HStack(spacing: 5) {
                ZStack {
                    Circle()
                        .stroke(Color.primary.opacity(0.14), lineWidth: 2)
                    Circle()
                        .trim(from: 0, to: CGFloat(max(0.02, info.fraction)))
                        .stroke(ringColor, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                }
                .frame(width: 13, height: 13)

                Text("\(info.percent)%")
                    .font(.system(size: 11, weight: .medium, design: .monospaced))
                    .foregroundStyle(info.fraction >= 0.70 ? ringColor : .secondary)
            }
            .padding(.horizontal, 7)
            .frame(height: 26)
            .background(Color.primary.opacity(0.05), in: Capsule())
            .overlay(Capsule().stroke(Color.primary.opacity(0.08), lineWidth: 1))
        }
        .buttonStyle(.plain)
        .popover(isPresented: $showContextUsagePopover, arrowEdge: .top) {
            contextUsagePopover
        }
        .help(
            registry.i18n.t(
                .composerContextWindowSummary,
                [
                    "used": formatCompactTokens(info.used),
                    "window": formatCompactTokens(info.window),
                    "percent": "\(info.percent)",
                ]
            )
        )
    }

    private var contextUsagePopover: some View {
        let info = activeContextUsage
        let barColor = contextToneColor(fraction: info.fraction)
        let remaining = max(0, info.window - info.used)
        let isReported = info.source == "reported"

        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 7) {
                Image(nsImage: BrandIconRenderer.cliIcon(
                    for: info.cli,
                    size: 14,
                    isDark: isDarkNow
                ))
                .interpolation(.high)
                .frame(width: 14, height: 14)

                Text(registry.i18n.t(.composerContextWindow))
                    .font(.system(size: 12.5, weight: .semibold))
                Spacer()
                Text(
                    isReported
                        ? registry.i18n.t(.composerCliReported)
                        : registry.i18n.t(.composerEstimated)
                )
                .font(.system(size: 10, weight: .medium))
                .foregroundStyle(isReported ? Color.green : Color.secondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(
                    (isReported ? Color.green : Color.primary).opacity(0.10),
                    in: Capsule()
                )
            }

            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Text(info.model)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    Spacer()
                    Text("\(formatCompactTokens(info.used)) / \(formatCompactTokens(info.window)) · \(info.percent)%")
                        .font(.system(size: 11, weight: .semibold, design: .monospaced))
                        .foregroundStyle(barColor)
                }

                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule()
                            .fill(Color.primary.opacity(0.08))
                        Capsule()
                            .fill(barColor)
                            .frame(width: max(4, geo.size.width * CGFloat(info.fraction)))
                    }
                }
                .frame(height: 6)
            }

            Divider()

            VStack(spacing: 4) {
                HStack {
                    Text(registry.i18n.t(.composerInputTokens))
                        .foregroundStyle(.secondary)
                    Spacer()
                    Text(formatCompactTokens(info.input))
                        .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                }
                if info.cached > 0 {
                    HStack {
                        Text(registry.i18n.t(.composerCachedTokens))
                            .foregroundStyle(.secondary)
                        Spacer()
                        Text(formatCompactTokens(info.cached))
                            .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                    }
                }
                if info.output > 0 {
                    HStack {
                        Text(registry.i18n.t(.composerOutputTokens))
                            .foregroundStyle(.secondary)
                        Spacer()
                        Text(formatCompactTokens(info.output))
                            .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                    }
                }
                HStack {
                    Text(registry.i18n.t(.composerRemainingTokens))
                        .foregroundStyle(.secondary)
                    Spacer()
                    Text(formatCompactTokens(remaining))
                        .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                }
            }
            .font(.system(size: 11.5))

            if !isReported {
                Text(registry.i18n.t(.composerEstimatedHint))
                .font(.system(size: 10.5))
                .foregroundStyle(.tertiary)
            }
        }
        .padding(14)
        .frame(width: 280)
    }

    private func imageAttachmentThumb(
        image: NSImage,
        filename: String,
        path: String,
        onRemove: @escaping () -> Void
    ) -> some View {
        ZStack(alignment: .topTrailing) {
            Image(nsImage: image)
                .resizable()
                .aspectRatio(contentMode: .fill)
                .frame(width: 44, height: 44)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .stroke(Color.primary.opacity(0.14), lineWidth: 1)
                )

            Button(action: onRemove) {
                Image(systemName: "xmark")
                    .font(.system(size: 8, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 15, height: 15)
                    .background(Color.black.opacity(0.70), in: Circle())
            }
            .buttonStyle(.plain)
            .offset(x: 4, y: -4)
        }
        .padding(.top, 4)
        .padding(.trailing, 4)
        .help("\(filename)\n\(path)")
    }

    private func mountedPill(icon: String, text: String, onRemove: @escaping () -> Void) -> some View {
        HStack(spacing: 5) {
            Image(systemName: icon)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(.secondary)
            Text(text)
                .font(.system(size: 11, weight: .medium, design: .monospaced))
                .lineLimit(1)
            Button(action: onRemove) {
                Image(systemName: "xmark")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .background(Color.primary.opacity(0.06), in: Capsule())
        .overlay(Capsule().stroke(Color.primary.opacity(0.10), lineWidth: 1))
    }

    // MARK: - Top Workspace & Branch Quick Switcher Bar

    private var topContextSwitcherBar: some View {
        HStack(spacing: 4) {
            Button {
                showTelemetry.toggle()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "desktopcomputer")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.secondary)
                    Circle()
                        .fill(registry.projection.runtimeMode == "live" ? Color.green : Color.orange)
                        .frame(width: 5.5, height: 5.5)
                    Text(registry.t("This Computer", "本机"))
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 7)
                .frame(height: 24)
                .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
            }
            .buttonStyle(.plain)
            .popover(isPresented: $showTelemetry, arrowEdge: .top) {
                runtimeTelemetryPopover
            }

            Text("·")
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(.tertiary)

            Button {
                showProjectSwitcher.toggle()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "folder")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(activeProject == nil ? .secondary : sendActiveBg)
                    Text(activeProject?.name ?? registry.t("No Project", "无项目"))
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 8.5, weight: .semibold))
                        .foregroundStyle(.tertiary)
                }
                .padding(.horizontal, 7)
                .frame(height: 24)
                .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
            }
            .buttonStyle(.plain)
            .popover(isPresented: $showProjectSwitcher, arrowEdge: .top) {
                workspaceSwitcherPopover
            }
            .help(registry.t("Quickly switch active project", "快速切换当前项目"))

            if let proj = activeProject {
                let dirs = projectDirs(for: proj)
                Text("·")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(.tertiary)

                Button {
                    showBranchPopover.toggle()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.system(size: 10.5, weight: .medium))
                        Text(activeBranchDisplay(for: proj))
                            .font(.system(size: 11, weight: .medium, design: .monospaced))
                            .lineLimit(1)
                        if dirs.count > 1 {
                            Text("· \(dirs.count) \(registry.t("dirs", "个目录"))")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(.tertiary)
                        }
                        Image(systemName: "chevron.down")
                            .font(.system(size: 8, weight: .semibold))
                            .foregroundStyle(.tertiary)
                    }
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 7)
                    .frame(height: 24)
                    .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                }
                .buttonStyle(.plain)
                .popover(isPresented: $showBranchPopover, arrowEdge: .top) {
                    branchAndDirsPopover(for: proj)
                }
            }

            Spacer(minLength: 8)
        }
        .padding(.horizontal, 8)
        .padding(.top, 2)
    }

    private var workspaceSwitcherPopover: some View {
        let trimmedFilter = projectFilter.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let projects = registry.projection.projects.filter { proj in
            trimmedFilter.isEmpty
                || proj.name.lowercased().contains(trimmedFilter)
                || proj.dir.lowercased().contains(trimmedFilter)
        }

        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(registry.t("Switch Project", "切换项目"))
                    .font(.system(size: 12.5, weight: .semibold))
                Spacer()
                Text("\(registry.projection.projects.count)")
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(.secondary)
            }

            if registry.projection.projects.count > 4 {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 11))
                        .foregroundStyle(.tertiary)
                    TextField(registry.t("Filter projects…", "筛选项目…"), text: $projectFilter)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12))
                }
                .padding(.horizontal, 8)
                .frame(height: 28)
                .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }

            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(projects) { proj in
                        let isSelected = proj.id == registry.projection.activeProjectId
                        let dirsCount = projectDirs(for: proj).count
                        Button {
                            registry.dispatchIntent(["kind": "project.select", "projectId": proj.id])
                            projectFilter = ""
                            showProjectSwitcher = false
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: "folder")
                                    .font(.system(size: 12))
                                    .foregroundStyle(isSelected ? sendActiveBg : .secondary)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(proj.name)
                                        .font(.system(size: 12.5, weight: isSelected ? .semibold : .medium))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Text(abbreviatedPath(proj.dir))
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                                Spacer(minLength: 6)
                                if dirsCount > 1 {
                                    Text("\(dirsCount)")
                                        .font(.system(size: 10, design: .monospaced))
                                        .foregroundStyle(.secondary)
                                        .padding(.horizontal, 5)
                                        .padding(.vertical, 2)
                                        .background(Color.primary.opacity(0.06), in: Capsule())
                                }
                                Text(proj.branch)
                                    .font(.system(size: 10.5, design: .monospaced))
                                    .foregroundStyle(.secondary)
                                if isSelected {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 11, weight: .semibold))
                                        .foregroundStyle(sendActiveBg)
                                }
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 6)
                            .background(
                                isSelected ? Color.primary.opacity(0.08) : Color.clear,
                                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                            )
                            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .frame(maxHeight: 230)

            Divider()

            Button {
                registry.dispatchIntent(["kind": "project.select", "projectId": NSNull()])
                projectFilter = ""
                showProjectSwitcher = false
            } label: {
                let noProject = activeProject == nil
                HStack(spacing: 8) {
                    Image(systemName: "bubble.left")
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
                    Text(registry.t("Quick Chat (No Project)", "快速对话（无项目）"))
                        .font(.system(size: 12, weight: noProject ? .semibold : .regular))
                    Spacer()
                    if noProject {
                        Image(systemName: "checkmark")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(sendActiveBg)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .background(
                    noProject ? Color.primary.opacity(0.07) : Color.clear,
                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                )
                .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            .buttonStyle(.plain)

            Button {
                showProjectSwitcher = false
                registry.dispatchIntent(["kind": "ui.setNewProjectDialog", "open": true])
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "plus.circle.fill")
                        .font(.system(size: 12.5))
                    Text(registry.t("Add Project…", "添加项目…"))
                        .font(.system(size: 12, weight: .semibold))
                    Spacer()
                }
                .foregroundStyle(sendActiveBg)
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            .buttonStyle(.plain)
        }
        .padding(12)
        .frame(width: 310)
    }

    private func branchAndDirsPopover(for project: SolirProjectProjection) -> some View {
        let dirs = projectDirs(for: project)
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(registry.t("Branch", "分支"))
                    .font(.system(size: 12, weight: .semibold))
                Spacer()
                Text(project.branch)
                    .font(.system(size: 11.5, design: .monospaced))
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.07), in: Capsule())
            }
            Divider()
            Text(registry.t("Bound Directories", "已绑定目录") + " (\(dirs.count))")
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(.secondary)
            ForEach(dirs, id: \.self) { dir in
                HStack(spacing: 6) {
                    Image(systemName: "folder")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                    Text(abbreviatedPath(dir))
                        .font(.system(size: 11, design: .monospaced))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Spacer(minLength: 4)
                    Button {
                        NSWorkspace.shared.open(URL(fileURLWithPath: dir))
                    } label: {
                        Image(systemName: "arrow.up.forward.square")
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .help(registry.t("Reveal in Finder", "在访达中打开"))
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            }
        }
        .padding(12)
        .frame(width: 320)
    }

    private var runtimeTelemetryPopover: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(registry.t("Runtime Context & Isolation", "运行时上下文与环境隔离"))
                    .font(.system(size: 13, weight: .semibold))
                Spacer()
                Text(registry.t("INV-12 Clean", "INV-12 已隔离"))
                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                    .foregroundStyle(.green)
            }
            LabeledContent(
                registry.t("Runtime Mode", "运行模式"),
                value: registry.projection.runtimeMode == "live"
                    ? registry.t("Live (solird)", "在线 (solird)")
                    : registry.t("Offline", "离线")
            )
            LabeledContent(registry.t("Ephemeral Config", "临时配置目录"), value: "~/.solir/runs/")
            Text(
                registry.t(
                    "Zero-intrusion guarantee: never mutates ~/.claude, ~/.codex, or ~/.gemini.",
                    "零侵入保障：绝不改写 ~/.claude、~/.codex 或 ~/.gemini。"
                )
            )
            .font(.system(size: 11))
            .foregroundStyle(.secondary)
        }
        .font(.system(size: 12))
        .padding(14)
        .frame(width: 290)
    }

    // MARK: - Unified Engine · Model · Effort Popover

    private var unifiedEngineModelPopover: some View {
        let discovered = registry.projection.clis
        let engines: [(id: String, name: String, found: Bool)] = discovered.isEmpty
            ? fallbackCliOptions.map { ($0.id, $0.short, true) }
            : discovered.map { cli in
                let shortName = fallbackCliOptions.first(where: { $0.id == cli.id })?.short ?? cli.name
                return (cli.id, shortName, cli.found)
            }

        return VStack(alignment: .leading, spacing: 12) {
            if isCliLocked {
                HStack(spacing: 8) {
                    Image(nsImage: BrandIconRenderer.cliIcon(
                        for: registry.projection.selectedCli,
                        size: 14,
                        isDark: isDarkNow
                    ))
                    .interpolation(.high)
                    .frame(width: 14, height: 14)

                    Text(activeCLI?.name ?? activeEngineShortLabel)
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(.primary)

                    Spacer()

                    HStack(spacing: 4) {
                        Image(systemName: "lock.fill")
                            .font(.system(size: 9.5, weight: .semibold))
                        Text(registry.t("Session Locked", "会话已锁定"))
                            .font(.system(size: 10.5, weight: .medium))
                    }
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(Color.primary.opacity(0.06), in: Capsule())
                }
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    Text(registry.t("Execution Engine (CLI)", "执行引擎 (CLI)"))
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(.secondary)

                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 82), spacing: 6)], spacing: 6) {
                        ForEach(engines, id: \.id) { eng in
                            let isSelected = eng.id == registry.projection.selectedCli
                            Button {
                                registry.dispatchIntent(["kind": "nav.setCli", "cli": eng.id])
                            } label: {
                                HStack(spacing: 5) {
                                    Image(nsImage: BrandIconRenderer.cliIcon(
                                        for: eng.id,
                                        size: 13,
                                        isDark: isSelected ? !isDarkNow : isDarkNow
                                    ))
                                    .interpolation(.high)
                                    .frame(width: 13, height: 13)
                                    Text(eng.name)
                                        .font(.system(size: 12, weight: isSelected ? .semibold : .medium))
                                        .lineLimit(1)
                                    Circle()
                                        .fill(eng.found ? Color.green : Color.secondary.opacity(0.35))
                                        .frame(width: 4.5, height: 4.5)
                                }
                                .foregroundStyle(isSelected ? sendActiveFg : .primary)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 6)
                                .background(
                                    isSelected ? sendActiveBg : Color.primary.opacity(0.05),
                                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            if !activeEffortLevels.isEmpty {
                Divider()
                SolirAnimatedEffortSlider(
                    levels: activeEffortLevels,
                    selectedEffort: registry.projection.selectedEffort,
                    defaultEffort: activeDefaultEffort,
                    modelName: activeModelDisplayLabel,
                    isDark: isDarkNow,
                    isZh: registry.isZh,
                    onSelectEffort: { effort in
                        registry.dispatchIntent(["kind": "nav.setEffort", "effort": effort])
                    }
                )
            }

            if !activeCLIModels.isEmpty {
                Divider()
                VStack(alignment: .leading, spacing: 6) {
                    Text(
                        registry.isZh
                            ? "\(activeEngineShortLabel) 模型"
                            : "\(activeEngineShortLabel) Models"
                    )
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(.secondary)

                    ScrollView {
                        VStack(alignment: .leading, spacing: 2) {
                            let useDefault = registry.projection.selectedModel.isEmpty
                                || !activeCLIModels.contains(registry.projection.selectedModel)
                            modelRow(
                                title: registry.isZh
                                    ? "默认 (\(activeDefaultModel))"
                                    : "Default (\(activeDefaultModel))",
                                modelID: activeDefaultModel,
                                isSelected: useDefault
                            ) {
                                registry.dispatchIntent(["kind": "nav.setModel", "model": ""])
                                showEngineModelPopover = false
                            }
                            ForEach(activeCLIModels, id: \.self) { mdl in
                                modelRow(
                                    title: mdl,
                                    modelID: mdl,
                                    isSelected: registry.projection.selectedModel == mdl
                                ) {
                                    registry.dispatchIntent(["kind": "nav.setModel", "model": mdl])
                                    showEngineModelPopover = false
                                }
                            }
                        }
                    }
                    .frame(maxHeight: 220)
                }
            }
        }
        .padding(14)
        .frame(width: 320)
        .focusEffectDisabled()
    }

    private func modelRow(
        title: String,
        modelID: String,
        isSelected: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(nsImage: BrandIconRenderer.modelVendorIcon(
                    for: modelID,
                    fallbackCLI: registry.projection.selectedCli,
                    size: 14,
                    isDark: isDarkNow
                ))
                .interpolation(.high)
                .frame(width: 14, height: 14)

                Text(title)
                    .font(.system(size: 12, weight: isSelected ? .semibold : .regular, design: .monospaced))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Spacer()
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.primary)
                }
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 6)
            .background(
                isSelected ? Color.primary.opacity(0.08) : Color.clear,
                in: RoundedRectangle(cornerRadius: 7, style: .continuous)
            )
            .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func composerQuoteBar(_ quote: SolirComposerQuoteProjection) -> some View {
        HStack(alignment: .top, spacing: 8) {
            RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                .fill(Color.accentColor)
                .frame(width: 2.5)

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Image(systemName: "quote.bubble")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(Color.accentColor)
                    Text("\(registry.i18n.t(.composerQuoting)) · \(quote.sourceLabel)")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Text(quote.text)
                    .font(.system(size: 12))
                    .foregroundStyle(.primary.opacity(0.88))
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer(minLength: 4)

            Button {
                registry.dispatchIntent(["kind": "composer.clearQuote"])
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 20, height: 20)
            }
            .buttonStyle(.plain)
            .help(registry.i18n.t(.composerClearQuote))
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(
            Color.primary.opacity(isDarkNow ? 0.08 : 0.045),
            in: RoundedRectangle(cornerRadius: 10, style: .continuous)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(innerCardBorder, lineWidth: 0.75)
        )
    }
}
