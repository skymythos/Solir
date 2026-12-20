import Foundation

public enum SolirIOSNativeSpecBridge {
    public static let supportedMethods: [String] = [
        "cache.get",
        "cache.put",
        "cache.evict",
        "storage.getString",
        "storage.setString",
        "storage.remove",
        "secureStorage.hasKey",
        "secureStorage.setSecret",
        "secureStorage.deleteSecret",
        "hostUI.setColorScheme",
        "hostUI.copyToClipboard",
        "hostUI.notify",
        "link.send",
        "link.onFrame",
        "trust.publicKey",
        "trust.authorize",
    ]
}

public protocol SolirUniFFINativeAdapter: Sendable {
    func cachePut(handle: String, bytes: Data)
    func cacheGet(handle: String) -> Data?
    func cacheEvict(handle: String) -> Bool
    func kvSet(key: String, value: String)
    func kvGet(key: String) -> String?
    func kvRemove(key: String) -> Bool
    func linkSend(frame: Data)
    func trustPublicKey() -> String
    func trustSignApproval(challengeHash: String, nonce: String, grantScope: String) -> String
    func verifyPqcOtaBundle(
        ed25519Pk: Data,
        mlDsa87Pk: Data,
        version: UInt64,
        manifestSeq: UInt64,
        expiresUnix: UInt64,
        payload: Data
    ) -> Bool
}

public struct SolirClefFrame: Equatable, Sendable {
    public let kind: UInt8
    public let payload: Data

    public init(kind: UInt8, payload: Data) {
        self.kind = kind
        self.payload = payload
    }
}

public enum SolirClefFrameCodec {
    public static let headerBytes = 5
    public static let maxPayloadBytes = 16 * 1024 * 1024

    public static func encode(_ frame: SolirClefFrame) -> Data? {
        guard frame.payload.count <= maxPayloadBytes else {
            return nil
        }
        var out = Data(capacity: headerBytes + frame.payload.count)
        out.append(frame.kind)
        var lengthBE = UInt32(frame.payload.count).bigEndian
        withUnsafeBytes(of: &lengthBE) { raw in
            out.append(contentsOf: raw)
        }
        out.append(frame.payload)
        return out
    }

    public static func decode(_ bytes: Data) -> SolirClefFrame? {
        guard bytes.count >= headerBytes else {
            return nil
        }
        let kind = bytes[bytes.startIndex]
        let lenStart = bytes.index(bytes.startIndex, offsetBy: 1)
        let lenEnd = bytes.index(lenStart, offsetBy: 4)
        let length = bytes[lenStart..<lenEnd].reduce(UInt32(0)) { acc, b in
            (acc << 8) | UInt32(b)
        }
        let payloadLen = Int(length)
        guard payloadLen <= maxPayloadBytes, bytes.count == headerBytes + payloadLen else {
            return nil
        }
        let payload = bytes.subdata(in: lenEnd..<bytes.endIndex)
        return SolirClefFrame(kind: kind, payload: payload)
    }
}

public actor SolirClefLinkClient {
    private let adapter: SolirUniFFINativeAdapter?

    public init(adapter: SolirUniFFINativeAdapter? = nil) {
        self.adapter = adapter
    }

    public func sendFrame(kind: UInt8, payload: Data) -> Bool {
        guard let encoded = SolirClefFrameCodec.encode(SolirClefFrame(kind: kind, payload: payload)) else {
            return false
        }
        adapter?.linkSend(frame: encoded)
        return adapter != nil
    }

    public func sendHeartbeat() -> Bool {
        sendFrame(kind: 0x01, payload: Data())
    }
}
