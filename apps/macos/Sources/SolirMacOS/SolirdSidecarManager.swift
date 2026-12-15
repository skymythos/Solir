import Darwin
import Foundation

/// Manages the local `solird` Clef daemon over a 0600 Unix domain socket with stdin handshake,
/// private NDJSON Keychain secret control stream, and ExitWithParent lifecycle (zero TCP ports).
final class SolirdSidecarManager: @unchecked Sendable {
    private var process: Process?
    private var stdinPipe: Pipe?
    private let stdinLock = NSLock()
    let socketPath: String
    let bootSecret: String
    let trust = SolirTrustSigner()
    let link = SolirSocketLink()
    let vault = SolirKeychainVault()
    let computerUse = SolirComputerUseManager()

    init() {
        let runDir = NSTemporaryDirectory()
        self.socketPath = "\(runDir)solir-\(getpid()).sock"
        var rnd = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, rnd.count, &rnd)
        self.bootSecret = rnd.map { String(format: "%02x", $0) }.joined()

        guard let binPath = Self.resolveSolirdBinary() else { return }
        let proc = Process()
        let inPipe = Pipe()
        let outPipe = Pipe()
        proc.executableURL = URL(fileURLWithPath: binPath)
        proc.arguments = ["--socket", socketPath, "--handshake-stdin"]
        proc.standardInput = inPipe
        proc.standardOutput = outPipe
        proc.standardError = FileHandle.nullDevice

        do {
            try proc.run()
            self.process = proc
            self.stdinPipe = inPipe
            startStdoutControlReader(pipe: outPipe)
            let initialSecrets = vault.exportAllForSidecar()
            let hsObj: [String: Any] = [
                "bootSecret": bootSecret,
                "devicePubKey": trust.publicKeyHex,
                "hostName": "macOS",
                "secrets": initialSecrets,
            ]
            if let data = try? JSONSerialization.data(withJSONObject: hsObj) {
                var line = data
                line.append(0x0A)
                inPipe.fileHandleForWriting.write(line)
            }
            Self.waitForSocketReady(path: socketPath, timeoutSeconds: 4.0)
        } catch {
            fputs("SolirMacOS: failed to launch solird sidecar: \(error)\n", stderr)
        }
    }

    /// Streams live Keychain secret updates strictly over the private parent->child stdin pipe.
    func syncSecrets(set: [String: String], delete: [String]) {
        stdinLock.lock()
        defer { stdinLock.unlock() }
        guard let pipe = stdinPipe else { return }
        let payload: [String: Any] = [
            "op": "secrets.sync",
            "set": set,
            "delete": delete,
        ]
        guard var data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        data.append(0x0A)
        pipe.fileHandleForWriting.write(data)
    }

    /// Streams host-owned embedded `cua-driver` socket availability to `solird` over stdin.
    func syncComputerUse(active: Bool, socketPath: String, binaryPath: String, hostBundleId: String) {
        stdinLock.lock()
        defer { stdinLock.unlock() }
        guard let pipe = stdinPipe else { return }
        let payload: [String: Any] = [
            "op": "computer_use.sync",
            "computerUse": [
                "active": active,
                "socketPath": socketPath,
                "binaryPath": binaryPath,
                "hostBundleId": hostBundleId,
            ],
        ]
        guard var data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        data.append(0x0A)
        pipe.fileHandleForWriting.write(data)
    }

    func stop() {
        computerUse.stop()
        link.close()
        stdinLock.lock()
        try? stdinPipe?.fileHandleForWriting.close()
        stdinPipe = nil
        stdinLock.unlock()
        if let proc = process, proc.isRunning {
            proc.terminate()
            proc.waitUntilExit()
        }
        process = nil
        unlink(socketPath)
    }

    private func startStdoutControlReader(pipe: Pipe) {
        let handle = pipe.fileHandleForReading
        let vaultRef = vault
        DispatchQueue.global(qos: .utility).async {
            var buffer = Data()
            while true {
                let chunk = handle.availableData
                if chunk.isEmpty {
                    break
                }
                buffer.append(chunk)
                while let nl = buffer.firstIndex(of: 0x0A) {
                    let lineData = buffer.subdata(in: buffer.startIndex..<nl)
                    buffer.removeSubrange(buffer.startIndex...nl)
                    Self.handleStdoutControlLine(lineData, vault: vaultRef)
                }
            }
            if !buffer.isEmpty {
                Self.handleStdoutControlLine(buffer, vault: vaultRef)
            }
        }
    }

    private static func handleStdoutControlLine(_ lineData: Data, vault: SolirKeychainVault) {
        guard let obj = try? JSONSerialization.jsonObject(with: lineData) as? [String: Any],
              let op = obj["op"] as? String,
              op == "secrets.persist" else {
            return
        }
        if let setMap = obj["set"] as? [String: String] {
            for (key, value) in setMap where !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !value.isEmpty {
                _ = vault.setSecret(key, value: value)
            }
        }
        if let delKeys = obj["delete"] as? [String] {
            for key in delKeys where !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                _ = vault.deleteSecret(key)
            }
        }
    }

    private static func resolveSolirdBinary() -> String? {
        if let bundled = Bundle.main.resourceURL?.appendingPathComponent("solird").path,
           FileManager.default.isExecutableFile(atPath: bundled) {
            return bundled
        }
        if let envBin = ProcessInfo.processInfo.environment["SOLIRD_BIN"],
           FileManager.default.isExecutableFile(atPath: envBin) {
            return envBin
        }
        let cwd = FileManager.default.currentDirectoryPath
        let bundleParent = Bundle.main.bundleURL.deletingLastPathComponent().path
        let candidates = [
            "\(cwd)/bin/solird",
            "\(cwd)/../../bin/solird",
            "\(bundleParent)/bin/solird",
        ]
        return candidates.first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    private static func waitForSocketReady(path: String, timeoutSeconds: TimeInterval) {
        let deadline = Date().addingTimeInterval(timeoutSeconds)
        while Date() < deadline {
            if FileManager.default.fileExists(atPath: path) {
                return
            }
            Thread.sleep(forTimeInterval: 0.03)
        }
    }
}
