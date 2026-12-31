//! Tauri Desktop Runtime i18n Store backed by unified `crates/native-modules` redb ACID L2 KV
//! and compiled `i18n_gen` flat arrays (Lean 4 & TLC verified admission protocol).

use serde::{Deserialize, Serialize};

use crate::bridge::DesktopShellRuntime;
use crate::i18n_gen::{
    normalize_locale, SolirTextKey, EN_US_TABLE, NATIVE_I18N_BUNDLED_SEQ, NATIVE_I18N_KEY_COUNT,
    NATIVE_I18N_REVISION, NATIVE_I18N_SCHEMA_HASH, ZH_CN_TABLE,
};

pub const I18N_PREF_KEY: &str = "solir.i18n.preference";
pub const I18N_OVERLAY_KEY: &str = "solir.i18n.ota_overlay";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum LocaleCode {
    #[serde(rename = "en-US")]
    EnUS,
    #[serde(rename = "zh-CN")]
    ZhCN,
}

impl LocaleCode {
    /// Normalizes a raw locale tag once at the L0 boundary.
    pub fn from_raw(raw: &str) -> Self {
        if normalize_locale(raw) == "zh-CN" {
            Self::ZhCN
        } else {
            Self::EnUS
        }
    }

    pub fn from_saved_pref(saved: Option<&str>) -> Self {
        match saved {
            Some("zh-CN") => Self::ZhCN,
            _ => Self::EnUS,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::EnUS => "en-US",
            Self::ZhCN => "zh-CN",
        }
    }

    fn bundled_table(self) -> ValidatedStringTable {
        let slice = match self {
            Self::EnUS => &EN_US_TABLE,
            Self::ZhCN => &ZH_CN_TABLE,
        };
        ValidatedStringTable(slice.iter().map(|s| (*s).to_string()).collect())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LocalePreference {
    System,
    Explicit,
}

impl LocalePreference {
    fn parse(raw: &str) -> Self {
        if raw == "system" {
            Self::System
        } else {
            Self::Explicit
        }
    }
}

/// String table guaranteed at L0 construction to hold at least `NATIVE_I18N_KEY_COUNT` non-empty entries.
#[derive(Debug, Clone)]
struct ValidatedStringTable(Vec<String>);

impl ValidatedStringTable {
    fn parse(strings: Vec<String>) -> Option<Self> {
        if strings.len() < NATIVE_I18N_KEY_COUNT || strings.iter().any(String::is_empty) {
            return None;
        }
        Some(Self(strings))
    }

    fn get(&self, key: SolirTextKey) -> &str {
        &self.0[key as usize]
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeI18nSyncPacket {
    pub op: String,
    pub locale: String,
    pub preference: String,
    pub pref_seq: u64,
    pub ota_epoch: u64,
    pub manifest_seq: u64,
    pub schema_prefix_hash: String,
    pub revision: String,
    pub strings: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedOverlay {
    epoch: u64,
    manifest_seq: u64,
    locale: String,
    schema_prefix_hash: String,
    revision: String,
    strings: Vec<String>,
}

struct ParsedI18nSync {
    locale: LocaleCode,
    preference: LocalePreference,
    pref_seq: u64,
    ota_epoch: u64,
    manifest_seq: u64,
    schema_prefix_hash: String,
    revision: String,
    strings: Option<ValidatedStringTable>,
}

impl ParsedI18nSync {
    /// Parses and validates an inbound `NativeI18nSyncPacket` once at the L0 boundary.
    fn parse(pkt: &NativeI18nSyncPacket) -> Self {
        Self {
            locale: LocaleCode::from_raw(&pkt.locale),
            preference: LocalePreference::parse(&pkt.preference),
            pref_seq: pkt.pref_seq,
            ota_epoch: pkt.ota_epoch,
            manifest_seq: pkt.manifest_seq,
            schema_prefix_hash: pkt.schema_prefix_hash.clone(),
            revision: pkt.revision.clone(),
            strings: pkt.strings.clone().and_then(ValidatedStringTable::parse),
        }
    }
}

struct ValidatedOverlay {
    epoch: u64,
    manifest_seq: u64,
    locale: LocaleCode,
    schema_prefix_hash: String,
    revision: String,
    table: ValidatedStringTable,
}

impl ValidatedOverlay {
    fn parse_persisted(raw: &str, active_ota_epoch: u64) -> Option<Self> {
        let ov = serde_json::from_str::<PersistedOverlay>(raw).ok()?;
        if ov.epoch != active_ota_epoch
            || ov.manifest_seq <= NATIVE_I18N_BUNDLED_SEQ
            || ov.schema_prefix_hash != NATIVE_I18N_SCHEMA_HASH
        {
            return None;
        }
        let table = ValidatedStringTable::parse(ov.strings)?;
        Some(Self {
            epoch: ov.epoch,
            manifest_seq: ov.manifest_seq,
            locale: LocaleCode::from_raw(&ov.locale),
            schema_prefix_hash: ov.schema_prefix_hash,
            revision: ov.revision,
            table,
        })
    }

    fn from_sync(sync: ParsedI18nSync, target_locale: LocaleCode) -> Option<Self> {
        if sync.locale != target_locale
            || sync.schema_prefix_hash != NATIVE_I18N_SCHEMA_HASH
            || sync.manifest_seq <= NATIVE_I18N_BUNDLED_SEQ
        {
            return None;
        }
        let table = sync.strings?;
        Some(Self {
            epoch: sync.ota_epoch,
            manifest_seq: sync.manifest_seq,
            locale: target_locale,
            schema_prefix_hash: sync.schema_prefix_hash,
            revision: sync.revision,
            table,
        })
    }

    fn to_persisted(&self) -> PersistedOverlay {
        PersistedOverlay {
            epoch: self.epoch,
            manifest_seq: self.manifest_seq,
            locale: self.locale.as_str().to_string(),
            schema_prefix_hash: self.schema_prefix_hash.clone(),
            revision: self.revision.clone(),
            strings: self.table.0.clone(),
        }
    }
}

pub struct DesktopI18nStore {
    pub locale: LocaleCode,
    pub pref_seq: u64,
    pub ota_epoch: u64,
    pub revision: String,
    active_table: ValidatedStringTable,
    active_overlay_locale: Option<LocaleCode>,
}

impl DesktopI18nStore {
    pub fn hydrate(runtime: &DesktopShellRuntime, active_ota_epoch: u64) -> Self {
        let saved_pref = runtime.kv_get(I18N_PREF_KEY).ok().flatten();
        let initial_locale = LocaleCode::from_saved_pref(saved_pref.as_deref());

        if let Ok(Some(raw)) = runtime.kv_get(I18N_OVERLAY_KEY) {
            if let Some(ov) = ValidatedOverlay::parse_persisted(&raw, active_ota_epoch) {
                return Self {
                    locale: ov.locale,
                    pref_seq: 0,
                    ota_epoch: active_ota_epoch,
                    revision: ov.revision,
                    active_table: ov.table,
                    active_overlay_locale: Some(ov.locale),
                };
            }
            let _ = runtime.kv_remove(I18N_OVERLAY_KEY);
        }

        Self {
            locale: initial_locale,
            pref_seq: 0,
            ota_epoch: active_ota_epoch,
            revision: NATIVE_I18N_REVISION.to_string(),
            active_table: initial_locale.bundled_table(),
            active_overlay_locale: None,
        }
    }

    pub fn t(&self, key: SolirTextKey) -> String {
        self.active_table.get(key).to_string()
    }

    pub fn apply_sync(
        &mut self,
        runtime: &DesktopShellRuntime,
        pkt: &NativeI18nSyncPacket,
    ) -> bool {
        let sync = ParsedI18nSync::parse(pkt);
        let accept_locale = sync.pref_seq >= self.pref_seq;
        let accept_epoch = sync.ota_epoch >= self.ota_epoch;
        if !accept_locale && !accept_epoch {
            return false;
        }

        let next_locale = if accept_locale {
            sync.locale
        } else {
            self.locale
        };

        if accept_locale {
            self.locale = next_locale;
            self.pref_seq = sync.pref_seq;
            match sync.preference {
                LocalePreference::System => {
                    let _ = runtime.kv_remove(I18N_PREF_KEY);
                }
                LocalePreference::Explicit => {
                    let _ = runtime.kv_set(I18N_PREF_KEY, next_locale.as_str());
                }
            }
        }

        if accept_epoch {
            self.ota_epoch = sync.ota_epoch;
            if let Some(ov) = ValidatedOverlay::from_sync(sync, next_locale) {
                if let Ok(json) = serde_json::to_string(&ov.to_persisted()) {
                    let _ = runtime.kv_set(I18N_OVERLAY_KEY, &json);
                }
                self.active_table = ov.table;
                self.active_overlay_locale = Some(next_locale);
                self.revision = ov.revision;
                return true;
            }
            self.reset_to_bundled(runtime, next_locale);
            return true;
        }

        if self.active_overlay_locale != Some(next_locale) {
            self.reset_to_bundled(runtime, next_locale);
        }
        true
    }

    fn reset_to_bundled(&mut self, runtime: &DesktopShellRuntime, locale: LocaleCode) {
        self.active_overlay_locale = None;
        self.active_table = locale.bundled_table();
        self.revision = NATIVE_I18N_REVISION.to_string();
        let _ = runtime.kv_remove(I18N_OVERLAY_KEY);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::DesktopTargetOS;

    fn sample_packet(strings: Option<Vec<String>>) -> NativeI18nSyncPacket {
        NativeI18nSyncPacket {
            op: "i18n.sync".into(),
            locale: "zh-CN".into(),
            preference: "zh-CN".into(),
            pref_seq: 1,
            ota_epoch: 2,
            manifest_seq: NATIVE_I18N_BUNDLED_SEQ + 1,
            schema_prefix_hash: NATIVE_I18N_SCHEMA_HASH.into(),
            revision: "ota-v2".into(),
            strings,
        }
    }

    #[test]
    fn overlay_parser_rejects_short_empty_wrong_schema_and_stale_seq_at_l0() {
        let mut short_strings: Vec<String> = ZH_CN_TABLE.iter().map(|s| (*s).to_string()).collect();
        short_strings.pop();
        let parsed_short = ParsedI18nSync::parse(&sample_packet(Some(short_strings)));
        assert!(ValidatedOverlay::from_sync(parsed_short, LocaleCode::ZhCN).is_none());

        let mut with_empty: Vec<String> = ZH_CN_TABLE.iter().map(|s| (*s).to_string()).collect();
        with_empty[0] = String::new();
        let parsed_empty = ParsedI18nSync::parse(&sample_packet(Some(with_empty)));
        assert!(ValidatedOverlay::from_sync(parsed_empty, LocaleCode::ZhCN).is_none());

        let valid_strings: Vec<String> = ZH_CN_TABLE.iter().map(|s| (*s).to_string()).collect();
        let mut wrong_schema = sample_packet(Some(valid_strings.clone()));
        wrong_schema.schema_prefix_hash = "bad-hash".into();
        assert!(ValidatedOverlay::from_sync(
            ParsedI18nSync::parse(&wrong_schema),
            LocaleCode::ZhCN
        )
        .is_none());

        let mut stale_seq = sample_packet(Some(valid_strings));
        stale_seq.manifest_seq = NATIVE_I18N_BUNDLED_SEQ;
        assert!(
            ValidatedOverlay::from_sync(ParsedI18nSync::parse(&stale_seq), LocaleCode::ZhCN)
                .is_none()
        );
    }

    #[test]
    fn hydrate_evicts_corrupt_persisted_overlay_at_l0() {
        let home = tempfile::tempdir().unwrap();
        let rt = DesktopShellRuntime::for_test(&home, DesktopTargetOS::MacOS, None);
        rt.kv_set(I18N_OVERLAY_KEY, "{not-valid-json").unwrap();
        let store = DesktopI18nStore::hydrate(&rt, 1);
        assert_eq!(store.revision, NATIVE_I18N_REVISION);
        assert_eq!(rt.kv_get(I18N_OVERLAY_KEY).unwrap(), None);
    }
}
