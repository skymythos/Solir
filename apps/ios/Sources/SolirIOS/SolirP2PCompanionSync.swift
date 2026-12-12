import Foundation

public enum SolirRelayTransportMode: String, Codable, Sendable, Equatable {
    case directLanMdns = "direct-lan-mdns"
    case irohP2PByoRelay = "iroh-p2p+byo-relay"
}

public struct SolirIrohTicket: Codable, Sendable, Equatable {
    public static let expectedX25519PublicKeyBytes = 32
    public static let expectedMlKem1024EncapsKeyBytes = 1568

    public let nodeLabel: String
    public let irohEndpointId: String
    public let relayMode: SolirRelayTransportMode
    public let byoRelayURL: URL?
    public let x25519PublicKey: Data
    public let mlKem1024EncapsKey: Data

    public init(
        nodeLabel: String,
        irohEndpointId: String,
        relayMode: SolirRelayTransportMode,
        byoRelayURL: URL? = nil,
        x25519PublicKey: Data,
        mlKem1024EncapsKey: Data
    ) {
        self.nodeLabel = nodeLabel
        self.irohEndpointId = irohEndpointId
        self.relayMode = relayMode
        self.byoRelayURL = byoRelayURL
        self.x25519PublicKey = x25519PublicKey
        self.mlKem1024EncapsKey = mlKem1024EncapsKey
    }

    public var isZeroCloudCompliant: Bool {
        switch relayMode {
        case .directLanMdns:
            return byoRelayURL == nil
        case .irohP2PByoRelay:
            guard let url = byoRelayURL,
                  let scheme = url.scheme?.lowercased(),
                  let host = url.host,
                  !host.isEmpty else {
                return false
            }
            return scheme == "https" || scheme == "http"
        }
    }

    public var hasValidHybridPqcKeys: Bool {
        x25519PublicKey.count == Self.expectedX25519PublicKeyBytes
            && mlKem1024EncapsKey.count == Self.expectedMlKem1024EncapsKeyBytes
    }
}

public struct SolirMobileApprovalCard: Codable, Identifiable, Sendable, Equatable {
    public let id: String
    public let sessionId: String
    public let summary: String
    public let impactScope: String
    public let challengeHash: String
    public let nonce: String
    public let createdAtUnixMs: UInt64

    public init(
        id: String,
        sessionId: String,
        summary: String,
        impactScope: String,
        challengeHash: String,
        nonce: String,
        createdAtUnixMs: UInt64
    ) {
        self.id = id
        self.sessionId = sessionId
        self.summary = summary
        self.impactScope = impactScope
        self.challengeHash = challengeHash
        self.nonce = nonce
        self.createdAtUnixMs = createdAtUnixMs
    }
}

public struct SolirTouchTerminalFrame: Codable, Sendable, Equatable {
    public let sessionId: String
    public let sequence: UInt64
    public let utf8Payload: Data
    public let timestampUnixMs: UInt64

    public init(
        sessionId: String,
        sequence: UInt64,
        utf8Payload: Data,
        timestampUnixMs: UInt64
    ) {
        self.sessionId = sessionId
        self.sequence = sequence
        self.utf8Payload = utf8Payload
        self.timestampUnixMs = timestampUnixMs
    }
}

public struct SolirAttentionDismissalEvent: Codable, Sendable, Equatable {
    public let sessionId: String
    public let sourceDeviceId: String
    public let dismissedAtUnixMs: UInt64

    public init(
        sessionId: String,
        sourceDeviceId: String,
        dismissedAtUnixMs: UInt64
    ) {
        self.sessionId = sessionId
        self.sourceDeviceId = sourceDeviceId
        self.dismissedAtUnixMs = dismissedAtUnixMs
    }
}

public actor SolirP2PCompanionSync {
    private static let attentionKeyPrefix = "solir.attention.dismissed."

    public private(set) var pairingTicket: SolirIrohTicket?
    public private(set) var dismissedAtBySession: [String: UInt64] = [:]
    public private(set) var pendingApprovalCards: [String: SolirMobileApprovalCard] = [:]

    private var terminalSequenceBySession: [String: UInt64] = [:]
    private let adapter: SolirUniFFINativeAdapter?

    public init(
        pairingTicket: SolirIrohTicket? = nil,
        adapter: SolirUniFFINativeAdapter? = nil
    ) {
        self.adapter = adapter
        if let ticket = pairingTicket, ticket.isZeroCloudCompliant {
            self.pairingTicket = ticket
        } else {
            self.pairingTicket = nil
        }
    }

    public func updatePairingTicket(_ ticket: SolirIrohTicket) -> Bool {
        let endpoint = ticket.irohEndpointId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !endpoint.isEmpty,
              ticket.isZeroCloudCompliant,
              ticket.hasValidHybridPqcKeys else {
            return false
        }
        pairingTicket = ticket
        return true
    }

    public func upsertApprovalCard(_ card: SolirMobileApprovalCard) {
        let cleanId = card.id.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanId.isEmpty else {
            return
        }
        pendingApprovalCards[cleanId] = card
    }

    public func removeApprovalCard(approvalId: String) {
        let cleanId = approvalId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanId.isEmpty else {
            return
        }
        pendingApprovalCards.removeValue(forKey: cleanId)
    }

    public func applyAttentionDismissal(_ event: SolirAttentionDismissalEvent) -> Bool {
        let sessionId = event.sessionId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sessionId.isEmpty else {
            return false
        }
        if let current = persistedDismissedAt(for: sessionId),
           event.dismissedAtUnixMs <= current {
            return false
        }
        dismissedAtBySession[sessionId] = event.dismissedAtUnixMs
        adapter?.kvSet(
            key: Self.attentionStorageKey(for: sessionId),
            value: String(event.dismissedAtUnixMs)
        )
        return true
    }

    public func isNotificationDismissed(
        sessionId: String,
        notificationUnixMs: UInt64
    ) -> Bool {
        let cleanSessionId = sessionId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanSessionId.isEmpty,
              let dismissedAt = persistedDismissedAt(for: cleanSessionId) else {
            return false
        }
        return dismissedAt >= notificationUnixMs
    }

    public func signAndResolveApproval(
        approvalId: String,
        challengeHash: String,
        nonce: String,
        grantScope: String
    ) -> String? {
        guard let adapter else {
            return nil
        }
        let cleanApprovalId = approvalId.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanChallenge = challengeHash.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanNonce = nonce.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanScope = grantScope.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanApprovalId.isEmpty,
              !cleanChallenge.isEmpty,
              !cleanNonce.isEmpty,
              !cleanScope.isEmpty else {
            return nil
        }
        if let pendingCard = pendingApprovalCards[cleanApprovalId] {
            guard pendingCard.challengeHash == cleanChallenge,
                  pendingCard.nonce == cleanNonce else {
                return nil
            }
        }
        let signature = adapter.trustSignApproval(
            challengeHash: cleanChallenge,
            nonce: cleanNonce,
            grantScope: cleanScope
        ).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !signature.isEmpty else {
            return nil
        }
        pendingApprovalCards.removeValue(forKey: cleanApprovalId)
        return signature
    }

    public func encodeTouchTerminalInput(
        sessionId: String,
        utf8Text: String
    ) -> SolirTouchTerminalFrame {
        let cleanSessionId = sessionId.trimmingCharacters(in: .whitespacesAndNewlines)
        let nextSequence = (terminalSequenceBySession[cleanSessionId] ?? 0) &+ 1
        terminalSequenceBySession[cleanSessionId] = nextSequence
        return SolirTouchTerminalFrame(
            sessionId: cleanSessionId,
            sequence: nextSequence,
            utf8Payload: Data(utf8Text.utf8),
            timestampUnixMs: Self.currentUnixMilliseconds()
        )
    }

    public func sendTouchTerminalInput(
        sessionId: String,
        utf8Text: String
    ) -> SolirTouchTerminalFrame? {
        guard let adapter else {
            return nil
        }
        let frame = encodeTouchTerminalInput(sessionId: sessionId, utf8Text: utf8Text)
        guard let encoded = try? JSONEncoder().encode(frame) else {
            return nil
        }
        adapter.linkSend(frame: encoded)
        return frame
    }

    private func persistedDismissedAt(for sessionId: String) -> UInt64? {
        if let cached = dismissedAtBySession[sessionId] {
            return cached
        }
        guard let raw = adapter?.kvGet(key: Self.attentionStorageKey(for: sessionId)),
              let parsed = UInt64(raw) else {
            return nil
        }
        dismissedAtBySession[sessionId] = parsed
        return parsed
    }

    private static func attentionStorageKey(for sessionId: String) -> String {
        "\(attentionKeyPrefix)\(sessionId)"
    }

    private static func currentUnixMilliseconds() -> UInt64 {
        let seconds = Date().timeIntervalSince1970
        if seconds <= 0 {
            return 0
        }
        return UInt64(seconds * 1000.0)
    }
}
