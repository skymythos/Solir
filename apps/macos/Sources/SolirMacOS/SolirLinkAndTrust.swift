import CryptoKit
import Darwin
import Foundation
import LocalAuthentication
import Security
import WebKit

/// Hardware/Keychain Ed25519 signer for Solir `TrustModule` (INV-03, INV-09).
final class SolirTrustSigner: @unchecked Sendable {
    private let key: Curve25519.Signing.PrivateKey
    let publicKeyHex: String

    init() {
        if let loaded = Self.loadOrCreateKeychainKey() {
            self.key = loaded
        } else {
            self.key = Curve25519.Signing.PrivateKey()
        }
        self.publicKeyHex = self.key.publicKey.rawRepresentation.map { String(format: "%02x", $0) }.joined()
    }

    func signApproval(challengeHash: String, nonce: String, grantScope: String) -> String {
        let canonical = "solir.clef.approval.v1|\(challengeHash.trimmingCharacters(in: .whitespacesAndNewlines))|\(nonce.trimmingCharacters(in: .whitespacesAndNewlines))|\(grantScope.lowercased())"
        guard let sig = try? key.signature(for: Data(canonical.utf8)) else {
            return ""
        }
        return sig.map { String(format: "%02x", $0) }.joined()
    }

    func authorizeBiometricIfNeeded(riskLevel: String, reason: String) async -> Bool {
        guard riskLevel == "critical" else { return true }
        let ctx = LAContext()
        var err: NSError?
        guard ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &err) else {
            return true // Graceful fallback to native Layer 2 sheet when TouchID is unavailable
        }
        return await withCheckedContinuation { cont in
            ctx.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { ok, _ in
                cont.resume(returning: ok)
            }
        }
    }

    private static func loadOrCreateKeychainKey() -> Curve25519.Signing.PrivateKey? {
        let service = "ai.solir.desktop.trust"
        let account = "device-ed25519-v1"
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
        ]
        var result: AnyObject?
        if SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
           let data = result as? Data,
           let restored = try? Curve25519.Signing.PrivateKey(rawRepresentation: data) {
            return restored
        }
        let fresh = Curve25519.Signing.PrivateKey()
        let add: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: fresh.rawRepresentation,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        _ = SecItemAdd(add as CFDictionary, nil)
        return fresh
    }
}

/// Opaque binary frame relay over Unix Domain Socket (`LinkModule`, zero domain awareness).
final class SolirSocketLink: @unchecked Sendable {
    static let frameKindPTYChunk: UInt8 = 0x31

    private let lock = NSLock()
    private let writeLock = NSLock()
    private var fd: Int32 = -1
    private var onFrame: ((Data) -> Void)?

    func connect(socketPath: String, bootSecret: String, onFrame: @escaping (Data) -> Void) -> Bool {
        let sock = socket(AF_UNIX, SOCK_STREAM, 0)
        guard sock >= 0 else { return false }

        var noSigPipe: Int32 = 1
        _ = setsockopt(sock, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(socketPath.utf8)
        guard bytes.count < MemoryLayout.size(ofValue: addr.sun_path) else {
            Darwin.close(sock)
            return false
        }
        withUnsafeMutableBytes(of: &addr.sun_path) { rawBuf in
            for (i, b) in bytes.enumerated() {
                rawBuf[i] = b
            }
            rawBuf[bytes.count] = 0
        }
        let len = socklen_t(MemoryLayout<sockaddr_un>.size)
        let ok = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(sock, $0, len) == 0
            }
        }
        guard ok else {
            Darwin.close(sock)
            return false
        }

        // Send one-time bootSecret handshake line
        let line = Data("\(bootSecret)\n".utf8)
        line.withUnsafeBytes { ptr in
            if let base = ptr.baseAddress {
                _ = Darwin.write(sock, base, line.count)
            }
        }

        lock.lock()
        self.fd = sock
        self.onFrame = onFrame
        lock.unlock()

        DispatchQueue.global(qos: .userInteractive).async { [weak self] in
            self?.readLoop(sock: sock)
        }
        return true
    }

    func sendFrame(_ data: Data) {
        writeLock.lock()
        defer { writeLock.unlock() }
        lock.lock()
        let currentFd = fd
        lock.unlock()
        guard currentFd >= 0 else { return }
        data.withUnsafeBytes { ptr in
            guard let base = ptr.baseAddress else { return }
            var offset = 0
            while offset < data.count {
                let n = Darwin.write(currentFd, base.advanced(by: offset), data.count - offset)
                if n < 0 && errno == EINTR { continue }
                if n <= 0 { break }
                offset += n
            }
        }
    }

    func close() {
        lock.lock()
        let currentFd = fd
        fd = -1
        lock.unlock()
        if currentFd >= 0 {
            Darwin.close(currentFd)
        }
    }

    private func readLoop(sock: Int32) {
        var header = [UInt8](repeating: 0, count: 5)
        while readExact(sock: sock, into: &header, count: 5) {
            let length = Int(UInt32(header[1]) << 24 | UInt32(header[2]) << 16 | UInt32(header[3]) << 8 | UInt32(header[4]))
            if length > 16 * 1024 * 1024 { break }
            var payload = [UInt8](repeating: 0, count: length)
            if length > 0 && !readExact(sock: sock, into: &payload, count: length) { break }
            var full = Data(header)
            full.append(contentsOf: payload)
            lock.lock()
            let cb = onFrame
            lock.unlock()
            cb?(full)
        }
    }

    private func readExact(sock: Int32, into buf: inout [UInt8], count: Int) -> Bool {
        var offset = 0
        while offset < count {
            let n = buf.withUnsafeMutableBytes { ptr in
                Darwin.read(sock, ptr.baseAddress!.advanced(by: offset), count - offset)
            }
            if n < 0 && errno == EINTR { continue }
            if n <= 0 { return false }
            offset += n
        }
        return true
    }
}
