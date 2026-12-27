package ai.solir.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * Android Runtime i18n Store backed by unified `SolirUniFFIKotlinAdapter`
 * (`crates/native-modules` redb ACID L2 KV) and compiled `SolirBundledI18n` flat arrays.
 */
class SolirAndroidI18nStore(
    private val uniffi: SolirUniFFIKotlinAdapter? = null,
    activeOtaEpoch: Int = 1,
) {
    companion object {
        private const val PREF_KEY = "solir.i18n.preference"
        private const val OVERLAY_KEY = "solir.i18n.ota_overlay"
    }

    var locale: String by mutableStateOf("en-US")
        private set
    private var prefSeq: Int = 0
    private var otaEpoch: Int = activeOtaEpoch
    private var revision: String = SolirBundledI18n.REVISION
    private var activeTable: List<String> by mutableStateOf(SolirBundledI18n.enUS)
    private var activeOverlayLocale: String? = null

    init {
        val osLocale = SolirBundledI18n.normalizeLocale(Locale.getDefault().toLanguageTag())
        val savedPref = uniffi?.kvGet(PREF_KEY)
        val initialLocale = if (savedPref == "en-US" || savedPref == "zh-CN") savedPref else osLocale

        val hydrated = tryHydrateOverlay(activeOtaEpoch)
        if (!hydrated) {
            uniffi?.kvRemove(OVERLAY_KEY)
            locale = initialLocale
            revision = SolirBundledI18n.REVISION
            activeTable = SolirBundledI18n.table(initialLocale)
            activeOverlayLocale = null
        }
    }

    private fun tryHydrateOverlay(currentEpoch: Int): Boolean {
        val raw = uniffi?.kvGet(OVERLAY_KEY) ?: return false
        return try {
            val obj = JSONObject(raw)
            val ep = obj.optInt("epoch", -1)
            val seq = obj.optInt("manifestSeq", -1)
            val hash = obj.optString("schemaPrefixHash", "")
            val loc = SolirBundledI18n.normalizeLocale(obj.optString("locale", "en-US"))
            val arr = obj.optJSONArray("strings") ?: return false
            if (ep != currentEpoch || seq <= SolirBundledI18n.BUNDLED_SEQ ||
                hash != SolirBundledI18n.SCHEMA_HASH || arr.length() < SolirBundledI18n.KEY_COUNT
            ) {
                return false
            }
            val list = List(arr.length()) { i -> arr.optString(i, "") }
            if (list.any { it.isEmpty() }) return false
            locale = loc
            revision = obj.optString("revision", SolirBundledI18n.REVISION)
            activeTable = list
            activeOverlayLocale = loc
            true
        } catch (_: Exception) {
            false
        }
    }

    fun t(key: SolirTextKey, params: Map<String, String> = emptyMap()): String {
        val idx = key.index
        var out = if (idx < activeTable.size) activeTable[idx] else SolirBundledI18n.enUS[idx]
        for ((k, v) in params) {
            out = out.replace("{{$k}}", v)
        }
        return out
    }

    fun applySyncJson(json: String) {
        val obj = try {
            JSONObject(json)
        } catch (_: Exception) {
            return
        }
        if (obj.optString("op") != "i18n.sync") return
        val pktLocale = SolirBundledI18n.normalizeLocale(obj.optString("locale", "en-US"))
        val pktPrefSeq = obj.optInt("prefSeq", 0)
        val pktEpoch = obj.optInt("otaEpoch", otaEpoch)
        val pktSeq = obj.optInt("manifestSeq", SolirBundledI18n.BUNDLED_SEQ)
        val pktHash = obj.optString("schemaPrefixHash", "")
        val pktRev = obj.optString("revision", SolirBundledI18n.REVISION)
        val pktArr = obj.optJSONArray("strings")

        val acceptLocale = pktPrefSeq >= prefSeq
        val acceptEpoch = pktEpoch >= otaEpoch
        if (!acceptLocale && !acceptEpoch) return

        val nextLocale = if (acceptLocale) pktLocale else locale
        if (acceptLocale) {
            locale = nextLocale
            prefSeq = pktPrefSeq
            val pref = obj.optString("preference", "")
            if (pref == "system") {
                uniffi?.kvRemove(PREF_KEY)
            } else if (pref.isNotEmpty()) {
                uniffi?.kvSet(PREF_KEY, nextLocale)
            }
        }

        if (acceptEpoch) {
            otaEpoch = pktEpoch
            val strings = pktArr?.let { arr -> List(arr.length()) { i -> arr.optString(i, "") } }
            val canOverlay =
                pktLocale == nextLocale &&
                    pktHash == SolirBundledI18n.SCHEMA_HASH &&
                    pktSeq > SolirBundledI18n.BUNDLED_SEQ &&
                    strings != null &&
                    strings.size >= SolirBundledI18n.KEY_COUNT &&
                    strings.none { it.isEmpty() }

            if (canOverlay) {
                activeTable = strings
                activeOverlayLocale = nextLocale
                revision = pktRev
                val persisted = JSONObject()
                    .put("epoch", pktEpoch)
                    .put("manifestSeq", pktSeq)
                    .put("locale", nextLocale)
                    .put("schemaPrefixHash", pktHash)
                    .put("revision", pktRev)
                    .put("strings", JSONArray(strings))
                uniffi?.kvSet(OVERLAY_KEY, persisted.toString())
            } else {
                activeOverlayLocale = null
                activeTable = SolirBundledI18n.table(nextLocale)
                revision = SolirBundledI18n.REVISION
                uniffi?.kvRemove(OVERLAY_KEY)
            }
        } else if (activeOverlayLocale != nextLocale) {
            activeOverlayLocale = null
            activeTable = SolirBundledI18n.table(nextLocale)
            revision = SolirBundledI18n.REVISION
            uniffi?.kvRemove(OVERLAY_KEY)
        }
    }
}
