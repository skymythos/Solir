use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex};

use native_modules::{HandleStore, IrohP2PConfig, SolirNativeCore, SolirPairingTicket};
use serde::{Deserialize, Serialize};

pub const SUPPORTED_NATIVE_METHODS: [&str; 21] = [
    "cache.get",
    "cache.put",
    "cache.evict",
    "storage.getString",
    "storage.setString",
    "storage.remove",
    "file.pickDirectory",
    "file.openInHost",
    "computerUse.status",
    "computerUse.setEnabled",
    "computerUse.requestPermissions",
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
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DesktopTargetOS {
    Windows,
    Linux,
    MacOS,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopShellCapabilities {
    pub target_os: DesktopTargetOS,
    pub supports_mica_or_backdrop: bool,
    pub supports_local_pty: bool,
    pub supports_p2p_direct: bool,
    pub supports_system_keychain: bool,
    pub solird_addr: String,
}

impl DesktopShellCapabilities {
    pub fn for_target(target_os: DesktopTargetOS, solird_addr: impl Into<String>) -> Self {
        let supports_mica_or_backdrop =
            matches!(target_os, DesktopTargetOS::Windows | DesktopTargetOS::MacOS);
        Self {
            target_os,
            supports_mica_or_backdrop,
            supports_local_pty: true,
            supports_p2p_direct: true,
            supports_system_keychain: true,
            solird_addr: solird_addr.into(),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ColorSchemePref {
    #[default]
    System,
    Light,
    Dark,
}

impl ColorSchemePref {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NonEmptyPath(String);

impl NonEmptyPath {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        if !std::path::Path::new(trimmed).is_absolute() || trimmed.contains('\0') {
            return Err("file.openInHost requires an absolute path".into());
        }
        Ok(Self(trimmed.to_string()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

pub fn parse_solir_attachment_uri(uri: &str) -> Option<(&str, &str)> {
    let rest = uri.strip_prefix("solir://attachments/")?;
    let (session_id, digest) = rest.split_once('/')?;
    if session_id.is_empty()
        || digest.is_empty()
        || session_id.contains("..")
        || digest.contains('/')
    {
        return None;
    }
    Some((session_id, digest))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SolirAttachmentHandle(String);

impl SolirAttachmentHandle {
    pub fn parse(uri: &str) -> Option<Self> {
        let (session_id, digest) = parse_solir_attachment_uri(uri)?;
        Some(Self(format!("solir://attachments/{session_id}/{digest}")))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SolirSchemeUri {
    Health,
    P2pTicket,
    Attachment(SolirAttachmentHandle),
}

impl SolirSchemeUri {
    pub fn parse(uri: &str) -> Option<Self> {
        if uri.starts_with("solir://health") {
            return Some(Self::Health);
        }
        if uri.starts_with("solir://p2p/ticket") {
            return Some(Self::P2pTicket);
        }
        SolirAttachmentHandle::parse(uri).map(Self::Attachment)
    }
}

const KEYCHAIN_INDEX_KV_KEY: &str = "solir.keychain.keys.v1";

pub struct KeychainVault {
    service: String,
    memory_only: bool,
    mem: Mutex<HashMap<String, String>>,
    tracked_keys: Mutex<BTreeSet<String>>,
    index_core: Option<Arc<SolirNativeCore>>,
}

fn with_silent_keychain<T>(operation: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    #[cfg(target_os = "macos")]
    let _guard = {
        use security_framework::os::macos::keychain::SecKeychain;
        static GUARD: Mutex<()> = Mutex::new(());
        let lock = GUARD.lock().map_err(|_| "Keychain is unavailable")?;
        let interactive = SecKeychain::user_interaction_allowed().map_err(|e| e.to_string())?;
        let disabled = interactive
            .then(SecKeychain::disable_user_interaction)
            .transpose()
            .map_err(|e| e.to_string())?;
        (disabled, lock)
    };
    operation()
}

impl KeychainVault {
    pub fn new(service: impl Into<String>, memory_only: bool) -> Self {
        Self::with_index(service, memory_only, None)
    }

    pub fn with_index(
        service: impl Into<String>,
        memory_only: bool,
        index_core: Option<Arc<SolirNativeCore>>,
    ) -> Self {
        let mut initial_keys = BTreeSet::new();
        if let Some(core) = index_core.as_ref().filter(|_| !memory_only) {
            if let Ok(Some(raw)) = core.kv_get(KEYCHAIN_INDEX_KV_KEY.to_string()) {
                if let Ok(keys) = serde_json::from_str::<Vec<String>>(&raw) {
                    initial_keys.extend(keys);
                }
            }
        }
        Self {
            service: service.into(),
            memory_only,
            mem: Mutex::new(HashMap::new()),
            tracked_keys: Mutex::new(initial_keys),
            index_core,
        }
    }

    fn persist_key_index(&self, keys: &BTreeSet<String>) {
        if self.memory_only {
            return;
        }
        if let Some(core) = &self.index_core {
            let list: Vec<&String> = keys.iter().collect();
            if let Ok(encoded) = serde_json::to_string(&list) {
                let _ = core.kv_set(KEYCHAIN_INDEX_KV_KEY.to_string(), encoded);
            }
        }
    }

    pub fn has_key(&self, key: &str) -> Result<bool, String> {
        let keys = self
            .tracked_keys
            .lock()
            .map_err(|_| "Keychain index unavailable")?;
        if !keys.contains(key) {
            return Ok(false);
        }
        if self.memory_only {
            return Ok(true);
        }
        with_silent_keychain(|| {
            let entry = keyring::Entry::new(&self.service, key).map_err(|e| e.to_string())?;
            match entry.get_password() {
                Ok(_) => Ok(true),
                Err(keyring::Error::NoEntry) => Ok(false),
                Err(err) => Err(err.to_string()),
            }
        })
    }

    pub fn set_secret(&self, key: &str, value: &str) -> Result<(), String> {
        if key.trim().is_empty() || key.trim() != key || value.is_empty() {
            return Err("Invalid secret".into());
        }
        let mut keys = self
            .tracked_keys
            .lock()
            .map_err(|_| "Keychain index unavailable")?;
        if self.memory_only {
            self.mem
                .lock()
                .map_err(|_| "Keychain unavailable")?
                .insert(key.into(), value.into());
        } else {
            with_silent_keychain(|| {
                let entry = keyring::Entry::new(&self.service, key).map_err(|e| e.to_string())?;
                entry.set_password(value).map_err(|e| e.to_string())
            })?;
        }
        keys.insert(key.into());
        self.persist_key_index(&keys);
        Ok(())
    }

    pub fn delete_secret(&self, key: &str) -> Result<(), String> {
        let mut keys = self
            .tracked_keys
            .lock()
            .map_err(|_| "Keychain index unavailable")?;
        if self.memory_only {
            self.mem
                .lock()
                .map_err(|_| "Keychain unavailable")?
                .remove(key);
        } else {
            with_silent_keychain(|| {
                let entry = keyring::Entry::new(&self.service, key).map_err(|e| e.to_string())?;
                match entry.delete_credential() {
                    Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                    Err(err) => Err(err.to_string()),
                }
            })?;
        }
        keys.remove(key);
        self.persist_key_index(&keys);
        Ok(())
    }

    pub fn export_all_secrets(&self) -> HashMap<String, String> {
        if self.memory_only {
            return self.mem.lock().map(|g| g.clone()).unwrap_or_default();
        }
        let Ok(keys) = self.tracked_keys.lock() else {
            return HashMap::new();
        };
        if keys.is_empty() {
            return HashMap::new();
        }
        with_silent_keychain(|| {
            Ok(keys
                .iter()
                .filter_map(|key| {
                    let entry = keyring::Entry::new(&self.service, key).ok()?;
                    let value = entry.get_password().ok()?;
                    (!value.is_empty()).then(|| (key.clone(), value))
                })
                .collect())
        })
        .unwrap_or_default()
    }
}

pub struct DesktopShellRuntime {
    pub capabilities: DesktopShellCapabilities,
    pub p2p: IrohP2PConfig,
    pub handles: HandleStore,
    pub core: Option<Arc<SolirNativeCore>>,
    pub keychain: Arc<KeychainVault>,
    pub color_scheme: ColorSchemePref,
    clipboard: Option<arboard::Clipboard>,
}

impl DesktopShellRuntime {
    pub fn new(target_os: DesktopTargetOS, byo_relay: Option<String>) -> Self {
        let memory_keychain = std::env::var("SOLIR_KEYCHAIN_MODE")
            .map(|v| v == "memory")
            .unwrap_or(cfg!(test));
        Self::with_home(
            target_os,
            byo_relay,
            &crate::sidecar::resolve_solir_home(),
            memory_keychain,
        )
    }

    #[cfg(test)]
    pub(crate) fn for_test(
        home: &tempfile::TempDir,
        target_os: DesktopTargetOS,
        byo_relay: Option<String>,
    ) -> Self {
        let runtime = Self::with_home(target_os, byo_relay, home.path(), true);
        assert!(
            runtime.core.is_some(),
            "failed to open isolated desktop database"
        );
        runtime
    }

    fn with_home(
        target_os: DesktopTargetOS,
        byo_relay: Option<String>,
        home: &Path,
        memory_keychain: bool,
    ) -> Self {
        let p2p = IrohP2PConfig::local_first("solir-desktop", byo_relay.clone());
        let db_path = home.join("index").join("desktop-l2.redb");
        let core = SolirNativeCore::open(
            db_path.to_string_lossy().into_owned(),
            "solir-desktop".into(),
            byo_relay,
        )
        .ok();
        let keychain = KeychainVault::with_index("ai.solir.desktop", memory_keychain, core.clone());
        Self {
            capabilities: DesktopShellCapabilities::for_target(target_os, "127.0.0.1:18790"),
            p2p,
            handles: HandleStore::default(),
            core,
            keychain: Arc::new(keychain),
            color_scheme: ColorSchemePref::System,
            clipboard: None,
        }
    }

    pub fn copy_to_clipboard(&mut self, text: String) -> Result<(), String> {
        let clipboard = match self.clipboard.as_mut() {
            Some(clipboard) => clipboard,
            None => self
                .clipboard
                .insert(arboard::Clipboard::new().map_err(|e| e.to_string())?),
        };
        clipboard.set_text(text).map_err(|e| e.to_string())
    }

    pub fn put_handle_bytes(&mut self, handle: &str, bytes: Vec<u8>) -> Result<(), String> {
        if let Some(core) = &self.core {
            core.cache_put(handle.to_string(), bytes.clone())
                .map_err(|e| e.to_string())?;
        }
        self.handles.put(handle.to_string(), bytes);
        Ok(())
    }

    pub fn get_handle_bytes(&self, handle: &str) -> Option<Vec<u8>> {
        if let Some(bytes) = self.handles.get(handle) {
            return Some(bytes.to_vec());
        }
        self.core
            .as_ref()
            .and_then(|core| core.cache_get(handle.to_string()).ok().flatten())
    }

    pub fn evict_handle_bytes(&mut self, handle: &str) -> bool {
        let mem = self.handles.evict(handle);
        let disk = self
            .core
            .as_ref()
            .and_then(|core| core.cache_evict(handle.to_string()).ok())
            .unwrap_or(false);
        mem || disk
    }

    pub fn kv_get(&self, key: &str) -> Result<Option<String>, String> {
        if key == KEYCHAIN_INDEX_KV_KEY {
            return Err("Reserved storage key".into());
        }
        match &self.core {
            Some(core) => core.kv_get(key.to_string()).map_err(|e| e.to_string()),
            None => Ok(None),
        }
    }

    pub fn kv_set(&self, key: &str, value: &str) -> Result<(), String> {
        if key == KEYCHAIN_INDEX_KV_KEY {
            return Err("Reserved storage key".into());
        }
        match &self.core {
            Some(core) => core
                .kv_set(key.to_string(), value.to_string())
                .map_err(|e| e.to_string()),
            None => Ok(()),
        }
    }

    pub fn kv_remove(&self, key: &str) -> Result<bool, String> {
        if key == KEYCHAIN_INDEX_KV_KEY {
            return Err("Reserved storage key".into());
        }
        match &self.core {
            Some(core) => core.kv_remove(key.to_string()).map_err(|e| e.to_string()),
            None => Ok(false),
        }
    }

    pub fn pairing_ticket(&self) -> Option<SolirPairingTicket> {
        self.core.as_ref().map(|c| c.pairing_ticket())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_and_linux_shells_satisfy_native_spec_and_inv13() {
        assert_eq!(SUPPORTED_NATIVE_METHODS.len(), 21);

        let win_home = tempfile::tempdir().unwrap();
        let mut win = DesktopShellRuntime::for_test(&win_home, DesktopTargetOS::Windows, None);
        assert!(win.capabilities.supports_mica_or_backdrop);
        assert!(win.kv_get(KEYCHAIN_INDEX_KV_KEY).is_err());
        assert!(win.kv_set(KEYCHAIN_INDEX_KV_KEY, "[]").is_err());
        assert!(win.kv_remove(KEYCHAIN_INDEX_KV_KEY).is_err());
        assert!(win.p2p.is_zero_centralization_compliant());

        win.put_handle_bytes("solir://attachments/s1/ff", vec![1, 2, 3, 4])
            .unwrap();
        assert_eq!(
            win.get_handle_bytes("solir://attachments/s1/ff"),
            Some(vec![1, 2, 3, 4])
        );

        win.keychain.set_secret("api_key", "sk-solir-test").unwrap();
        assert!(win.keychain.has_key("api_key").unwrap());
        let exported = win.keychain.export_all_secrets();
        assert_eq!(
            exported.get("api_key").map(String::as_str),
            Some("sk-solir-test")
        );
        win.keychain.delete_secret("api_key").unwrap();
        assert!(!win.keychain.has_key("api_key").unwrap());
        assert!(!win.keychain.export_all_secrets().contains_key("api_key"));

        let linux_home = tempfile::tempdir().unwrap();
        let linux = DesktopShellRuntime::for_test(
            &linux_home,
            DesktopTargetOS::Linux,
            Some("https://relay.internal".into()),
        );
        assert!(!linux.capabilities.supports_mica_or_backdrop);
        assert!(linux.capabilities.supports_local_pty);
        assert!(linux.p2p.is_zero_centralization_compliant());
    }

    #[test]
    fn parses_valid_solir_uris_and_rejects_traversal() {
        assert_eq!(
            parse_solir_attachment_uri("solir://attachments/sess-1/abcdef"),
            Some(("sess-1", "abcdef"))
        );
        assert_eq!(
            parse_solir_attachment_uri("solir://attachments/../etc/passwd"),
            None
        );
        assert_eq!(parse_solir_attachment_uri("https://example.com/a"), None);

        assert_eq!(
            SolirSchemeUri::parse("solir://health"),
            Some(SolirSchemeUri::Health)
        );
        assert_eq!(
            SolirSchemeUri::parse("solir://p2p/ticket"),
            Some(SolirSchemeUri::P2pTicket)
        );
        assert_eq!(
            SolirSchemeUri::parse("solir://attachments/sess-1/abcdef"),
            Some(SolirSchemeUri::Attachment(SolirAttachmentHandle(
                "solir://attachments/sess-1/abcdef".into()
            )))
        );
        assert_eq!(
            SolirSchemeUri::parse("solir://attachments/../etc/passwd"),
            None
        );
        assert_eq!(SolirSchemeUri::parse("solir://unknown/route"), None);
    }

    #[test]
    fn non_empty_path_rejects_blank_inputs_at_l0() {
        assert!(NonEmptyPath::parse("").is_err());
        assert!(NonEmptyPath::parse("--args").is_err());
        assert!(NonEmptyPath::parse("file:///tmp/example").is_err());
        assert!(NonEmptyPath::parse("   \t\n ").is_err());
        assert_eq!(
            NonEmptyPath::parse("  /tmp/solir  ").unwrap().as_str(),
            "/tmp/solir"
        );
    }
}
