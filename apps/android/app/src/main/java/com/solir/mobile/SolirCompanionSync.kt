package com.solir.mobile

import java.net.URI
import java.nio.charset.StandardCharsets

enum class SolirRelayTransportMode(val wireValue: String) {
    DIRECT_LAN_MDNS("direct-lan-mdns"),
    IROH_P2P_BYO_RELAY("iroh-p2p+byo-relay"),
}

data class SolirIrohTicket(
    val nodeLabel: String,
    val irohEndpointId: String,
    val relayMode: SolirRelayTransportMode,
    val byoRelayUrl: String? = null,
    val x25519PublicKey: ByteArray,
    val mlKem1024EncapsKey: ByteArray,
) {
    fun isZeroCloudCompliant(): Boolean {
        return when (relayMode) {
            SolirRelayTransportMode.DIRECT_LAN_MDNS -> byoRelayUrl.isNullOrBlank()
            SolirRelayTransportMode.IROH_P2P_BYO_RELAY -> {
                val rawUrl = byoRelayUrl?.trim().orEmpty()
                if (rawUrl.isEmpty()) {
                    return false
                }
                val parsed = runCatching { URI(rawUrl) }.getOrNull() ?: return false
                val scheme = parsed.scheme?.lowercase().orEmpty()
                val host = parsed.host.orEmpty()
                host.isNotEmpty() && (scheme == "https" || scheme == "http")
            }
        }
    }

    fun hasValidHybridPqcKeys(): Boolean {
        return x25519PublicKey.size == EXPECTED_X25519_PUBLIC_KEY_BYTES &&
            mlKem1024EncapsKey.size == EXPECTED_ML_KEM_1024_ENCAPS_KEY_BYTES
    }

    override fun equals(other: Any?): Boolean {
        if (this === other) {
            return true
        }
        if (other !is SolirIrohTicket) {
            return false
        }
        return nodeLabel == other.nodeLabel &&
            irohEndpointId == other.irohEndpointId &&
            relayMode == other.relayMode &&
            byoRelayUrl == other.byoRelayUrl &&
            x25519PublicKey.contentEquals(other.x25519PublicKey) &&
            mlKem1024EncapsKey.contentEquals(other.mlKem1024EncapsKey)
    }

    override fun hashCode(): Int {
        var result = nodeLabel.hashCode()
        result = 31 * result + irohEndpointId.hashCode()
        result = 31 * result + relayMode.hashCode()
        result = 31 * result + (byoRelayUrl?.hashCode() ?: 0)
        result = 31 * result + x25519PublicKey.contentHashCode()
        result = 31 * result + mlKem1024EncapsKey.contentHashCode()
        return result
    }

    companion object {
        const val EXPECTED_X25519_PUBLIC_KEY_BYTES: Int = 32
        const val EXPECTED_ML_KEM_1024_ENCAPS_KEY_BYTES: Int = 1568
    }
}

data class SolirMobileApprovalCard(
    val id: String,
    val sessionId: String,
    val summary: String,
    val impactScope: String,
    val challengeHash: String,
    val nonce: String,
    val createdAtUnixMs: Long,
)

data class SolirAttentionDismissalEvent(
    val sessionId: String,
    val sourceDeviceId: String,
    val dismissedAtUnixMs: Long,
)

data class SolirTouchTerminalFrame(
    val sessionId: String,
    val sequence: Long,
    val utf8Payload: ByteArray,
    val timestampUnixMs: Long,
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) {
            return true
        }
        if (other !is SolirTouchTerminalFrame) {
            return false
        }
        return sessionId == other.sessionId &&
            sequence == other.sequence &&
            utf8Payload.contentEquals(other.utf8Payload) &&
            timestampUnixMs == other.timestampUnixMs
    }

    override fun hashCode(): Int {
        var result = sessionId.hashCode()
        result = 31 * result + sequence.hashCode()
        result = 31 * result + utf8Payload.contentHashCode()
        result = 31 * result + timestampUnixMs.hashCode()
        return result
    }
}

fun interface SolirApprovalSigner {
    fun signApproval(challengeHash: String, nonce: String, grantScope: String): String?
}

class SolirCompanionSync(
    initialPairingTicket: SolirIrohTicket? = null,
    private val approvalSigner: SolirApprovalSigner? = null,
    private val clockUnixMs: () -> Long = { System.currentTimeMillis() },
) {
    private val lock = Any()
    private var pairingTicket: SolirIrohTicket? = filterCompliantTicket(initialPairingTicket)
    private val dismissedAtBySession: MutableMap<String, Long> = HashMap()
    private val pendingApprovalCards: MutableMap<String, SolirMobileApprovalCard> = HashMap()
    private val terminalSequenceBySession: MutableMap<String, Long> = HashMap()

    fun currentPairingTicket(): SolirIrohTicket? {
        return synchronized(lock) {
            pairingTicket
        }
    }

    fun updatePairingTicket(ticket: SolirIrohTicket): Boolean {
        synchronized(lock) {
            if (ticket.irohEndpointId.trim().isEmpty()) {
                return false
            }
            if (!ticket.isZeroCloudCompliant() || !ticket.hasValidHybridPqcKeys()) {
                return false
            }
            pairingTicket = ticket
            return true
        }
    }

    fun upsertApprovalCard(card: SolirMobileApprovalCard) {
        synchronized(lock) {
            val cleanId = card.id.trim()
            if (cleanId.isEmpty()) {
                return
            }
            pendingApprovalCards[cleanId] = card
        }
    }

    fun removeApprovalCard(approvalId: String) {
        synchronized(lock) {
            val cleanId = approvalId.trim()
            if (cleanId.isEmpty()) {
                return
            }
            pendingApprovalCards.remove(cleanId)
        }
    }

    fun pendingApprovals(): List<SolirMobileApprovalCard> {
        return synchronized(lock) {
            pendingApprovalCards.values.toList()
        }
    }

    fun applyAttentionDismissal(event: SolirAttentionDismissalEvent): Boolean {
        synchronized(lock) {
            val sessionId = event.sessionId.trim()
            if (sessionId.isEmpty()) {
                return false
            }
            val current = dismissedAtBySession[sessionId]
            if (current != null && event.dismissedAtUnixMs <= current) {
                return false
            }
            dismissedAtBySession[sessionId] = event.dismissedAtUnixMs
            return true
        }
    }

    fun isNotificationDismissed(sessionId: String, notificationUnixMs: Long): Boolean {
        synchronized(lock) {
            val cleanSessionId = sessionId.trim()
            if (cleanSessionId.isEmpty()) {
                return false
            }
            val dismissedAt = dismissedAtBySession[cleanSessionId] ?: return false
            return dismissedAt >= notificationUnixMs
        }
    }

    fun signAndResolveApproval(
        approvalId: String,
        challengeHash: String,
        nonce: String,
        grantScope: String,
    ): String? {
        val signer = approvalSigner ?: return null
        val cleanApprovalId = approvalId.trim()
        val cleanChallenge = challengeHash.trim()
        val cleanNonce = nonce.trim()
        val cleanScope = grantScope.trim()
        if (cleanApprovalId.isEmpty() || cleanChallenge.isEmpty() || cleanNonce.isEmpty() || cleanScope.isEmpty()) {
            return null
        }
        synchronized(lock) {
            val pendingCard = pendingApprovalCards[cleanApprovalId]
            if (pendingCard != null) {
                if (pendingCard.challengeHash != cleanChallenge || pendingCard.nonce != cleanNonce) {
                    return null
                }
            }
        }
        val signature = signer.signApproval(cleanChallenge, cleanNonce, cleanScope)?.trim().orEmpty()
        if (signature.isEmpty()) {
            return null
        }
        synchronized(lock) {
            pendingApprovalCards.remove(cleanApprovalId)
        }
        return signature
    }

    fun encodeTouchTerminalInput(sessionId: String, utf8Text: String): SolirTouchTerminalFrame {
        return synchronized(lock) {
            val cleanSessionId = sessionId.trim()
            val nextSequence = (terminalSequenceBySession[cleanSessionId] ?: 0L) + 1L
            terminalSequenceBySession[cleanSessionId] = nextSequence
            SolirTouchTerminalFrame(
                sessionId = cleanSessionId,
                sequence = nextSequence,
                utf8Payload = utf8Text.toByteArray(StandardCharsets.UTF_8),
                timestampUnixMs = clockUnixMs(),
            )
        }
    }

    companion object {
        private fun filterCompliantTicket(ticket: SolirIrohTicket?): SolirIrohTicket? {
            if (ticket == null) {
                return null
            }
            if (!ticket.isZeroCloudCompliant()) {
                return null
            }
            return ticket
        }
    }
}
