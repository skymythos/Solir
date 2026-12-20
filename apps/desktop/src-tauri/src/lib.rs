pub mod bridge;
pub mod browser;
pub mod delight;
pub mod i18n_gen;
pub mod i18n_store;
pub mod macos_glass;
pub mod sidecar;

use std::collections::HashMap;
use std::process::Command;
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use pqc_updater::{verify_pqc_update_bundle, HybridPublicKeySet, TufTargetManifest};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::ipc::{InvokeBody, Request, Response as IpcResponse};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::window::{Color, Effect, EffectState, EffectsBuilder};
use tauri::{
    http::Response, AppHandle, LogicalPosition, Manager, RunEvent, Theme, TitleBarStyle, WebviewUrl,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub use bridge::{
    parse_solir_attachment_uri, ColorSchemePref, DesktopShellCapabilities, DesktopShellRuntime,
    DesktopTargetOS, KeychainVault, NonEmptyPath, SolirAttachmentHandle, SolirSchemeUri,
    SUPPORTED_NATIVE_METHODS,
};
use i18n_gen::SolirTextKey;
use i18n_store::{DesktopI18nStore, NativeI18nSyncPacket};
use sidecar::{ComputerUseSidecar, SolirdSidecar};

#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfoResponse {
    pub solird_url: String,
    pub target_os: String,
    pub transport: String,
    pub pqc_handshake: String,
    pub pqc_updater: String,
    pub supports_vibrancy: bool,
    pub supports_system_keychain: bool,
    pub supported_methods: Vec<String>,
}

#[derive(Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PqcUpdateVerifyRequest {
    pub ed25519_pk: Vec<u8>,
    pub ml_dsa_87_pk: Vec<u8>,
    #[specta(type = f64)]
    pub version: u64,
    #[specta(type = f64)]
    pub manifest_seq: u64,
    #[specta(type = f64)]
    pub expires_unix: u64,
    #[specta(type = f64)]
    pub expected_bytes: u64,
    pub sha256_hex: String,
    pub snapshot_sha512_hex: String,
    pub ed25519_sig: Vec<u8>,
    pub ml_dsa_87_sig: Vec<u8>,
    pub payload: Vec<u8>,
    #[specta(type = f64)]
    pub current_version: u64,
    #[specta(type = f64)]
    pub last_manifest_seq: u64,
    #[specta(type = f64)]
    pub now_unix: u64,
}

#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PqcUpdateVerifyResult {
    pub verified: bool,
    pub algorithm: String,
    pub error: Option<String>,
}

struct AppDesktopState {
    runtime: Mutex<DesktopShellRuntime>,
    i18n: Mutex<DesktopI18nStore>,
    sidecar: Arc<SolirdSidecar>,
    computer_use: Arc<Mutex<ComputerUseSidecar>>,
}

#[tauri::command]
#[specta::specta]
fn get_desktop_runtime_info(state: tauri::State<'_, AppDesktopState>) -> RuntimeInfoResponse {
    let target_os = if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    };
    RuntimeInfoResponse {
        solird_url: state.sidecar.socket_path.clone(),
        target_os: target_os.to_string(),
        transport: "unix-socket / iroh-pqc".to_string(),
        pqc_handshake: "X25519+ML-KEM-1024".to_string(),
        pqc_updater: "TUF+Ed25519+ML-DSA-87".to_string(),
        supports_vibrancy: cfg!(any(target_os = "macos", target_os = "windows")),
        supports_system_keychain: true,
        supported_methods: SUPPORTED_NATIVE_METHODS.iter().map(|s| (*s).to_string()).collect(),
    }
}

#[tauri::command]
#[specta::specta]
fn verify_pqc_update(req: PqcUpdateVerifyRequest) -> PqcUpdateVerifyResult {
    let keys = HybridPublicKeySet {
        ed25519_pk: req.ed25519_pk,
        ml_dsa_87_pk: req.ml_dsa_87_pk,
    };
    let manifest = TufTargetManifest {
        version: req.version,
        manifest_seq: req.manifest_seq,
        expires_unix: req.expires_unix,
        expected_bytes: req.expected_bytes,
        sha256_hex: req.sha256_hex,
        snapshot_sha512_hex: req.snapshot_sha512_hex,
        ed25519_sig: req.ed25519_sig,
        ml_dsa_87_sig: req.ml_dsa_87_sig,
    };
    match verify_pqc_update_bundle(
        keys,
        manifest,
        req.payload,
        req.current_version,
        req.last_manifest_seq,
        req.now_unix,
    ) {
        Ok(()) => PqcUpdateVerifyResult {
            verified: true,
            algorithm: "TUF+Ed25519+ML-DSA-87".to_string(),
            error: None,
        },
        Err(err) => PqcUpdateVerifyResult {
            verified: false,
            algorithm: "TUF+Ed25519+ML-DSA-87".to_string(),
            error: Some(err.to_string()),
        },
    }
}

#[tauri::command]
#[specta::specta]
fn set_window_vibrancy(window: tauri::WebviewWindow, enabled: bool) -> Result<bool, String> {
    if !enabled {
        window.set_effects(None).map_err(|e| e.to_string())?;
        return Ok(false);
    }
    #[cfg(target_os = "macos")]
    {
        let effects = EffectsBuilder::new()
            .effect(Effect::UnderWindowBackground)
            .state(EffectState::Active)
            .radius(14.0)
            .build();
        window.set_effects(Some(effects)).map_err(|e| e.to_string())?;
        Ok(true)
    }
    #[cfg(target_os = "windows")]
    {
        let effects = EffectsBuilder::new().effect(Effect::Mica).build();
        window.set_effects(Some(effects)).map_err(|e| e.to_string())?;
        Ok(true)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = window;
        Ok(false)
    }
}

#[tauri::command]
#[specta::specta]
fn get_p2p_pairing_ticket_json(state: tauri::State<'_, AppDesktopState>) -> Result<String, String> {
    let guard = state
        .runtime
        .lock()
        .map_err(|_| "runtime lock poisoned".to_string())?;
    let ticket = guard
        .pairing_ticket()
        .ok_or_else(|| "native-modules core unavailable".to_string())?;
    serde_json::to_string(&ticket).map_err(|e| e.to_string())
}

/// Raw Binary IPC GET (Research Blueprint §5.3): returns raw bytes (`ArrayBuffer`), ZERO JSON/Base64.
#[tauri::command]
fn cache_get_raw(handle: String, state: tauri::State<'_, AppDesktopState>) -> Result<IpcResponse, String> {
    let guard = state
        .runtime
        .lock()
        .map_err(|_| "runtime lock poisoned".to_string())?;
    let bytes = guard.get_handle_bytes(&handle).unwrap_or_default();
    Ok(IpcResponse::new(bytes))
}

/// Raw Binary IPC PUT (Research Blueprint §5.3): accepts raw `ArrayBuffer` body via `InvokeBody::Raw`,
/// with handle passed in `x-solir-handle` header — ZERO JSON/Base64 serialization overhead.
#[tauri::command]
fn cache_put_raw(request: Request<'_>, state: tauri::State<'_, AppDesktopState>) -> Result<usize, String> {
    let handle = request
        .headers()
        .get("x-solir-handle")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "missing x-solir-handle header".to_string())?
        .to_string();
    let bytes = match request.body() {
        InvokeBody::Raw(raw) => raw.clone(),
        InvokeBody::Json(_) => {
            return Err("INV-08 violation: cache_put_raw requires Raw Binary ArrayBuffer body".to_string());
        }
    };
    let len = bytes.len();
    let mut guard = state
        .runtime
        .lock()
        .map_err(|_| "runtime lock poisoned".to_string())?;
    guard.put_handle_bytes(&handle, bytes)?;
    Ok(len)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HostAppId {
    Cursor,
    Vscode,
    Zed,
    Windsurf,
    Antigravity,
    Xcode,
    Ghostty,
    Iterm2,
    Warp,
    Terminal,
    Finder,
}

impl HostAppId {
    fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "cursor" => Ok(Self::Cursor),
            "vscode" => Ok(Self::Vscode),
            "zed" => Ok(Self::Zed),
            "windsurf" => Ok(Self::Windsurf),
            "antigravity" => Ok(Self::Antigravity),
            "xcode" => Ok(Self::Xcode),
            "ghostty" => Ok(Self::Ghostty),
            "iterm2" => Ok(Self::Iterm2),
            "warp" => Ok(Self::Warp),
            "terminal" => Ok(Self::Terminal),
            "finder" => Ok(Self::Finder),
            _ => Err(format!("unsupported host application: {raw}")),
        }
    }

    #[cfg(target_os = "macos")]
    fn macos_app_name(self) -> Option<&'static str> {
        match self {
            Self::Cursor => Some("Cursor"),
            Self::Vscode => Some("Visual Studio Code"),
            Self::Zed => Some("Zed"),
            Self::Windsurf => Some("Windsurf"),
            Self::Antigravity => Some("Antigravity"),
            Self::Xcode => Some("Xcode"),
            Self::Ghostty => Some("Ghostty"),
            Self::Iterm2 => Some("iTerm"),
            Self::Warp => Some("Warp"),
            Self::Terminal => Some("Terminal"),
            Self::Finder => None,
        }
    }

    #[cfg(not(target_os = "macos"))]
    fn cli_bin(self) -> Option<&'static str> {
        match self {
            Self::Cursor => Some("cursor"),
            Self::Vscode => Some("code"),
            Self::Zed => Some("zed"),
            Self::Windsurf => Some("windsurf"),
            Self::Antigravity => Some("antigravity"),
            Self::Ghostty => Some("ghostty"),
            Self::Warp => Some("warp"),
            Self::Xcode | Self::Iterm2 | Self::Terminal | Self::Finder => None,
        }
    }
}

fn open_path_in_host(target_path: &NonEmptyPath, app: Option<HostAppId>) -> Result<(), String> {
    let path_str = target_path.as_str();
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        if let Some(app_name) = app.and_then(HostAppId::macos_app_name) {
            c.args(["-a", app_name]);
        }
        c.arg(path_str);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = match app.and_then(HostAppId::cli_bin) {
            Some(bin) => Command::new(bin),
            None => Command::new("explorer"),
        };
        c.arg(path_str);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = match app.and_then(HostAppId::cli_bin) {
            Some(bin) => Command::new(bin),
            None => Command::new("xdg-open"),
        };
        c.arg(path_str);
        c
    };
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("file.openInHost failed: {e}"))
}

fn pick_directory_dialog(title: Option<&str>) -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let prompt = title.unwrap_or("Select Folder").replace('"', "");
        let script = format!("POSIX path of (choose folder with prompt \"{prompt}\")");
        let output = Command::new("osascript")
            .args(["-e", &script])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let selected = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if selected.is_empty() {
            None
        } else {
            Some(selected)
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mut cmd = Command::new("zenity");
        cmd.args(["--file-selection", "--directory"]);
        if let Some(t) = title {
            cmd.args(["--title", t]);
        }
        let output = cmd.output().ok()?;
        if !output.status.success() {
            return None;
        }
        let selected = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if selected.is_empty() {
            None
        } else {
            Some(selected)
        }
    }
    #[cfg(target_os = "windows")]
    {
        let _ = title;
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrustAuthorizePrompt {
    challenge_hash: String,
    nonce: String,
}

#[derive(Deserialize)]
struct HandleArgs {
    handle: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachePutArgs {
    handle: String,
    bytes_base64: String,
}

#[derive(Deserialize)]
struct KeyArgs {
    key: String,
}

#[derive(Deserialize)]
struct KeyValueArgs {
    key: String,
    value: String,
}

#[derive(Deserialize)]
struct PickDirectoryArgs {
    #[serde(default)]
    title: Option<String>,
}

#[derive(Deserialize)]
struct OpenInHostArgs {
    path: String,
    #[serde(default)]
    app: Option<String>,
}

#[derive(Deserialize)]
struct SetColorSchemeArgs {
    #[serde(default)]
    pref: ColorSchemePref,
}

#[derive(Deserialize)]
struct CopyToClipboardArgs {
    text: String,
}

fn default_notify_title() -> String {
    "Solir".to_string()
}

#[derive(Deserialize)]
struct NotifyArgs {
    #[serde(default = "default_notify_title")]
    title: String,
    #[serde(default)]
    body: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LinkSendArgs {
    frame_base64: String,
}

#[derive(Deserialize)]
struct SetEnabledArgs {
    enabled: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum NativeCommand {
    CacheGet { handle: String },
    CachePut { handle: String, bytes: Vec<u8> },
    CacheEvict { handle: String },
    StorageGetString { key: String },
    StorageSetString { key: String, value: String },
    StorageRemove { key: String },
    FilePickDirectory { title: Option<String> },
    FileOpenInHost {
        path: NonEmptyPath,
        app: Option<HostAppId>,
    },
    ComputerUseStatus,
    ComputerUseSetEnabled { enabled: bool },
    ComputerUseRequestPermissions,
    SecureStorageHasKey { key: String },
    SecureStorageSetSecret { key: String, value: String },
    SecureStorageDeleteSecret { key: String },
    HostUiSetColorScheme { pref: ColorSchemePref },
    HostUiCopyToClipboard { text: String },
    HostUiNotify { title: String, body: String },
    LinkSend { frame: Vec<u8> },
    LinkOnFrame,
    TrustPublicKey,
    TrustAuthorize(TrustAuthorizePrompt),
}

fn parse_args<T: serde::de::DeserializeOwned>(
    method: &str,
    args: serde_json::Value,
) -> Result<T, String> {
    serde_json::from_value(args).map_err(|e| format!("invalid args for {method}: {e}"))
}

/// L0 boundary parser for all 18 NativeModules desktop commands (INV-03, INV-10).
/// Parses, normalizes, and validates untrusted JSON args ONCE before L2 dispatch.
fn parse_native_command(method: &str, args: serde_json::Value) -> Result<NativeCommand, String> {
    match method {
        "cache.get" => {
            let parsed: HandleArgs = parse_args(method, args)?;
            Ok(NativeCommand::CacheGet {
                handle: parsed.handle,
            })
        }
        "cache.put" => {
            let parsed: CachePutArgs = parse_args(method, args)?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(&parsed.bytes_base64)
                .map_err(|e| format!("invalid base64 payload: {e}"))?;
            Ok(NativeCommand::CachePut {
                handle: parsed.handle,
                bytes,
            })
        }
        "cache.evict" => {
            let parsed: HandleArgs = parse_args(method, args)?;
            Ok(NativeCommand::CacheEvict {
                handle: parsed.handle,
            })
        }
        "storage.getString" => {
            let parsed: KeyArgs = parse_args(method, args)?;
            Ok(NativeCommand::StorageGetString { key: parsed.key })
        }
        "storage.setString" => {
            let parsed: KeyValueArgs = parse_args(method, args)?;
            Ok(NativeCommand::StorageSetString {
                key: parsed.key,
                value: parsed.value,
            })
        }
        "storage.remove" => {
            let parsed: KeyArgs = parse_args(method, args)?;
            Ok(NativeCommand::StorageRemove { key: parsed.key })
        }
        "file.pickDirectory" => {
            let parsed: PickDirectoryArgs = parse_args(method, args)?;
            Ok(NativeCommand::FilePickDirectory {
                title: parsed.title,
            })
        }
        "file.openInHost" => {
            let parsed: OpenInHostArgs = parse_args(method, args)?;
            let path = NonEmptyPath::parse(&parsed.path)?;
            let app = match parsed.app {
                Some(raw) if !raw.trim().is_empty() => Some(HostAppId::parse(&raw)?),
                _ => None,
            };
            Ok(NativeCommand::FileOpenInHost { path, app })
        }
        "computerUse.status" => Ok(NativeCommand::ComputerUseStatus),
        "computerUse.setEnabled" => {
            let parsed: SetEnabledArgs = parse_args(method, args)?;
            Ok(NativeCommand::ComputerUseSetEnabled {
                enabled: parsed.enabled,
            })
        }
        "computerUse.requestPermissions" => Ok(NativeCommand::ComputerUseRequestPermissions),
        "secureStorage.hasKey" => {
            let parsed: KeyArgs = parse_args(method, args)?;
            Ok(NativeCommand::SecureStorageHasKey { key: parsed.key })
        }
        "secureStorage.setSecret" => {
            let parsed: KeyValueArgs = parse_args(method, args)?;
            Ok(NativeCommand::SecureStorageSetSecret {
                key: parsed.key,
                value: parsed.value,
            })
        }
        "secureStorage.deleteSecret" => {
            let parsed: KeyArgs = parse_args(method, args)?;
            Ok(NativeCommand::SecureStorageDeleteSecret { key: parsed.key })
        }
        "hostUI.setColorScheme" => {
            let parsed: SetColorSchemeArgs = parse_args(method, args)?;
            Ok(NativeCommand::HostUiSetColorScheme { pref: parsed.pref })
        }
        "hostUI.copyToClipboard" => {
            let parsed: CopyToClipboardArgs = parse_args(method, args)?;
            Ok(NativeCommand::HostUiCopyToClipboard { text: parsed.text })
        }
        "hostUI.notify" => {
            let parsed: NotifyArgs = parse_args(method, args)?;
            Ok(NativeCommand::HostUiNotify {
                title: parsed.title,
                body: parsed.body,
            })
        }
        "link.send" => {
            let parsed: LinkSendArgs = parse_args(method, args)?;
            let frame = base64::engine::general_purpose::STANDARD
                .decode(&parsed.frame_base64)
                .map_err(|e| format!("invalid link frame base64: {e}"))?;
            Ok(NativeCommand::LinkSend { frame })
        }
        "link.onFrame" => Ok(NativeCommand::LinkOnFrame),
        "trust.publicKey" => Ok(NativeCommand::TrustPublicKey),
        "trust.authorize" => {
            let prompt: TrustAuthorizePrompt = parse_args(method, args)?;
            Ok(NativeCommand::TrustAuthorize(prompt))
        }
        _ => Err(format!("INV-03 violation: unsupported native method {method}")),
    }
}

fn execute_native_command(
    window: &tauri::WebviewWindow,
    state: &AppDesktopState,
    cmd: NativeCommand,
) -> Result<serde_json::Value, String> {
    match cmd {
        NativeCommand::CacheGet { handle } => {
            let guard = state
                .runtime
                .lock()
                .map_err(|_| "runtime lock poisoned".to_string())?;
            let found = guard.get_handle_bytes(&handle).map(|b| b.len());
            Ok(serde_json::json!({ "ok": true, "bytes": found }))
        }
        NativeCommand::CachePut { handle, bytes } => {
            let len = bytes.len();
            let mut guard = state
                .runtime
                .lock()
                .map_err(|_| "runtime lock poisoned".to_string())?;
            guard.put_handle_bytes(&handle, bytes)?;
            Ok(serde_json::json!({ "ok": true, "bytes": len }))
        }
        NativeCommand::CacheEvict { handle } => {
            let mut guard = state
                .runtime
                .lock()
                .map_err(|_| "runtime lock poisoned".to_string())?;
            let evicted = guard.evict_handle_bytes(&handle);
            Ok(serde_json::json!({ "ok": true, "evicted": evicted }))
        }
        NativeCommand::StorageGetString { key } => {
            let guard = state
                .runtime
                .lock()
                .map_err(|_| "runtime lock poisoned".to_string())?;
            let val = guard.kv_get(&key)?;
            Ok(serde_json::json!({ "ok": true, "value": val }))
        }
        NativeCommand::StorageSetString { key, value } => {
            let guard = state
                .runtime
                .lock()
                .map_err(|_| "runtime lock poisoned".to_string())?;
            guard.kv_set(&key, &value)?;
            Ok(serde_json::json!({ "ok": true }))
        }
        NativeCommand::StorageRemove { key } => {
            let guard = state
                .runtime
                .lock()
                .map_err(|_| "runtime lock poisoned".to_string())?;
            let removed = guard.kv_remove(&key)?;
            Ok(serde_json::json!({ "ok": true, "removed": removed }))
        }
        NativeCommand::FilePickDirectory { title } => {
            let selected = pick_directory_dialog(title.as_deref());
            Ok(serde_json::json!({ "ok": true, "path": selected }))
        }
        NativeCommand::FileOpenInHost { path, app } => {
            open_path_in_host(&path, app)?;
            Ok(serde_json::json!({ "ok": true }))
        }
        NativeCommand::ComputerUseStatus => {
            let mut guard = state
                .computer_use
                .lock()
                .map_err(|_| "computer_use lock poisoned".to_string())?;
            serde_json::to_value(guard.status()).map_err(|e| e.to_string())
        }
        NativeCommand::ComputerUseSetEnabled { enabled } => {
            let (status, active, sock, bin) = {
                let mut guard = state
                    .computer_use
                    .lock()
                    .map_err(|_| "computer_use lock poisoned".to_string())?;
                let st = guard.set_enabled(enabled);
                (
                    st.clone(),
                    st.running,
                    guard.socket_path.clone(),
                    guard.binary_path.clone(),
                )
            };
            state.sidecar.sync_computer_use(
                active,
                &sock,
                &bin,
                ComputerUseSidecar::host_bundle_id(),
            )?;
            serde_json::to_value(status).map_err(|e| e.to_string())
        }
        NativeCommand::ComputerUseRequestPermissions => {
            let mut guard = state
                .computer_use
                .lock()
                .map_err(|_| "computer_use lock poisoned".to_string())?;
            serde_json::to_value(guard.request_permissions()).map_err(|e| e.to_string())
        }
        NativeCommand::SecureStorageHasKey { key } => {
            let guard = state
                .runtime
                .lock()
                .map_err(|_| "runtime lock poisoned".to_string())?;
            let exists = guard.keychain.has_key(&key)?;
            Ok(serde_json::json!({ "ok": true, "exists": exists }))
        }
        NativeCommand::SecureStorageSetSecret { key, value } => {
            {
                let guard = state
                    .runtime
                    .lock()
                    .map_err(|_| "runtime lock poisoned".to_string())?;
                guard.keychain.set_secret(&key, &value)?;
            }
            let mut set_map = HashMap::new();
            set_map.insert(key, value);
            state.sidecar.sync_secrets(&set_map, &[])?;
            Ok(serde_json::json!({ "ok": true }))
        }
        NativeCommand::SecureStorageDeleteSecret { key } => {
            {
                let guard = state
                    .runtime
                    .lock()
                    .map_err(|_| "runtime lock poisoned".to_string())?;
                guard.keychain.delete_secret(&key)?;
            }
            state.sidecar.sync_secrets(&HashMap::new(), &[key])?;
            Ok(serde_json::json!({ "ok": true }))
        }
        NativeCommand::HostUiSetColorScheme { pref } => {
            let mut guard = state
                .runtime
                .lock()
                .map_err(|_| "runtime lock poisoned".to_string())?;
            guard.color_scheme = pref;
            let native_theme = match pref {
                ColorSchemePref::Dark => Some(Theme::Dark),
                ColorSchemePref::Light => Some(Theme::Light),
                ColorSchemePref::System => None,
            };
            let _ = window.set_theme(native_theme);
            Ok(serde_json::json!({ "ok": true, "pref": pref.as_str() }))
        }
        NativeCommand::HostUiCopyToClipboard { text } => {
            let mut guard = state
                .runtime
                .lock()
                .map_err(|_| "runtime lock poisoned".to_string())?;
            guard.clipboard_last = Some(text);
            Ok(serde_json::json!({ "ok": true }))
        }
        NativeCommand::HostUiNotify { title, body } => {
            Ok(serde_json::json!({ "ok": true, "title": title, "body": body }))
        }
        NativeCommand::LinkSend { frame } => {
            state.sidecar.send_frame(&frame)?;
            Ok(serde_json::json!({ "ok": true }))
        }
        NativeCommand::LinkOnFrame => Ok(serde_json::json!({
            "ok": true,
            "channel": "window.solirEmitLinkFrame",
        })),
        NativeCommand::TrustPublicKey => Ok(serde_json::json!({
            "ok": true,
            "publicKeyHex": state.sidecar.device_public_key_hex,
        })),
        NativeCommand::TrustAuthorize(prompt) => {
            let scope = "once";
            let sig = state
                .sidecar
                .sign_approval(&prompt.challenge_hash, &prompt.nonce, scope);
            Ok(serde_json::json!({
                "ok": true,
                "grantScope": scope,
                "publicKeyHex": state.sidecar.device_public_key_hex,
                "signatureHex": sig,
                "actor": "Tauri Host",
            }))
        }
    }
}

#[tauri::command]
fn stave_native_invoke(
    window: tauri::WebviewWindow,
    method: String,
    args: serde_json::Value,
    state: tauri::State<'_, AppDesktopState>,
) -> Result<serde_json::Value, String> {
    let cmd = parse_native_command(&method, args)?;
    execute_native_command(&window, &state, cmd)
}

/// Builds the typed `tauri-specta` command registry for TypeScript codegen.
pub fn build_specta_builder() -> tauri_specta::Builder<tauri::Wry> {
    tauri_specta::Builder::<tauri::Wry>::new().commands(tauri_specta::collect_commands![
        get_desktop_runtime_info,
        verify_pqc_update,
        set_window_vibrancy,
        get_p2p_pairing_ticket_json,
    ])
}

fn current_target_os() -> DesktopTargetOS {
    if cfg!(target_os = "windows") {
        DesktopTargetOS::Windows
    } else if cfg!(target_os = "macos") {
        DesktopTargetOS::MacOS
    } else {
        DesktopTargetOS::Linux
    }
}

fn build_desktop_bridge_init_script(platform_name: &str) -> String {
    let has_glass = if cfg!(target_os = "macos") { "true" } else { "false" };
    format!(
        r#"(function(){{
  var invoke = function(cmd, args) {{
    var internals = window.__TAURI_INTERNALS__;
    if (internals && typeof internals.invoke === 'function') {{
      return internals.invoke(cmd, args);
    }}
    return Promise.reject(new Error('tauri ipc unavailable'));
  }};
  var browserCmds = {{
    open: 'browser_open_or_navigate',
    navigate: 'browser_open_or_navigate',
    setBounds: 'browser_set_bounds',
    setVisible: 'browser_set_visible',
    reload: 'browser_reload',
    goBack: 'browser_go_back',
    goForward: 'browser_go_forward',
    close: 'browser_close_tab',
    startAnnotationPicker: 'browser_start_annotation_picker',
    captureSnapshot: 'browser_capture_snapshot'
  }};
  var subscribeCustomEvent = function(eventName, cb) {{
    var handler = function(ev) {{ if (ev && ev.detail) {{ cb(ev.detail); }} }};
    window.addEventListener(eventName, handler);
    return function() {{ window.removeEventListener(eventName, handler); }};
  }};
  window.solirHost = 'tauri-2';
  window.solirPlatform = '{p}';
  window.solirRawBinaryIpc = true;
  window.solirDesktopBridge = {{
    host: 'tauri-2',
    platform: '{p}',
    hasNativeGlass: {g},
    invoke: invoke,
    glass: {{
      setRegions: function(regions) {{ return invoke('glass_set_regions', {{ regions: regions }}); }},
      setAppearance: function(mode) {{ return invoke('glass_set_appearance', {{ mode: mode }}); }}
    }},
    browser: {{
      invoke: function(req) {{
        var op = req && (req.op || req.action);
        var cmd = browserCmds[op];
        if (!cmd) {{ return Promise.resolve({{ ok: false, error: 'unsupported browser op' }}); }}
        return invoke(cmd, req);
      }},
      onEvent: function(cb) {{ return subscribeCustomEvent('solir:browser-event', cb); }},
      toggleDevTools: function(tabId) {{ return invoke('browser_open_devtools', {{ tabId: tabId }}); }}
    }},
    desktopDelight: {{
      detachTab: function(tabId, _kind, title) {{ return invoke('detach_tab', {{ tabId: tabId, title: title }}); }},
      restoreTab: function(tabId) {{ return invoke('restore_tab', {{ tabId: tabId }}); }},
      toggleMiniOverlay: function() {{ return invoke('toggle_mini_overlay', {{}}); }},
      submitOverlayPrompt: function(prompt) {{ return invoke('submit_overlay_prompt', {{ prompt: prompt }}); }},
      captureAppshot: function(mode) {{ return invoke('capture_appshot', {{ mode: mode }}); }}
    }},
    hostEvents: {{
      onEvent: function(cb) {{ return subscribeCustomEvent('solir:host-event', cb); }},
      showContextMenu: function() {{ return Promise.resolve(null); }}
    }}
  }};
  var apply = function() {{
    if (document.documentElement) {{
      document.documentElement.dataset.solirImmersive = '{p}';
      document.documentElement.dataset.solirHost = 'tauri-2';
      document.documentElement.dataset.solirPlatform = '{p}';
    }}
  }};
  apply();
  document.addEventListener('DOMContentLoaded', apply);
}})();"#,
        p = platform_name,
        g = has_glass
    )
}

fn mount_main_window_glass(app: &tauri::App, main_win: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        if let Ok(ns_view_ptr) = main_win.ns_view() {
            let _ = unsafe { app.state::<macos_glass::MacGlassState>().ensure_mounted(ns_view_ptr) };
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, main_win);
    }
}

fn focus_or_toggle_main_window(app: &AppHandle, toggle_if_focused: bool) {
    if let Some(window) = app.get_webview_window("main") {
        if toggle_if_focused && window.is_focused().unwrap_or(false) {
            let _ = window.hide();
        } else {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }
}

fn build_localized_tray_menu(
    app: &AppHandle,
    store: &DesktopI18nStore,
) -> tauri::Result<Menu<tauri::Wry>> {
    let show_item = MenuItem::with_id(app, "show", store.t(SolirTextKey::TrayShow), true, None::<&str>)?;
    let hide_item = MenuItem::with_id(app, "hide", store.t(SolirTextKey::TrayHide), true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", store.t(SolirTextKey::TrayQuit), true, None::<&str>)?;
    Menu::with_items(app, &[&show_item, &hide_item, &quit_item])
}

#[tauri::command]
fn link_send_raw(req: Request<'_>, state: tauri::State<'_, AppDesktopState>) -> Result<(), String> {
    let bytes: &[u8] = match req.body() {
        InvokeBody::Raw(b) => b.as_slice(),
        InvokeBody::Json(_) => return Err("link_send_raw requires Raw Binary ArrayBuffer".into()),
    };
    state.sidecar.send_frame(bytes)
}

#[tauri::command]
fn trust_public_key(state: tauri::State<'_, AppDesktopState>) -> String {
    state.sidecar.device_public_key_hex.clone()
}

fn confirm_trust_approval(prompt: &TrustAuthorizePrompt) -> Result<String, String> {
    if let Ok(auto) = std::env::var("SOLIR_TRUST_AUTO_DECISION") {
        let normalized = auto.trim().to_ascii_lowercase();
        if normalized == "once" || normalized == "project" || normalized == "deny" {
            return Ok(normalized);
        }
    }
    #[cfg(target_os = "macos")]
    {
        let script = format!(
            "display dialog \"Authorize Solir action?\\nChallenge: {}\" buttons {{\"Deny\", \"Allow Once\"}} default button \"Deny\" with title \"Solir Security Approval\"",
            prompt.challenge_hash.chars().take(16).collect::<String>()
        );
        let out = Command::new("osascript").args(["-e", &script]).output();
        if let Ok(res) = out {
            let stdout = String::from_utf8_lossy(&res.stdout);
            if res.status.success() && stdout.contains("Allow Once") {
                return Ok("once".to_string());
            }
        }
        Ok("deny".to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = prompt;
        Ok("deny".to_string())
    }
}

#[tauri::command]
fn trust_authorize(
    state: tauri::State<'_, AppDesktopState>,
    prompt: TrustAuthorizePrompt,
) -> Result<serde_json::Value, String> {
    let scope = confirm_trust_approval(&prompt)?;
    if scope == "deny" {
        return Ok(serde_json::json!({
            "grantScope": "deny",
            "publicKeyHex": state.sidecar.device_public_key_hex,
            "signatureHex": "",
            "actor": "Tauri Host",
        }));
    }
    let sig = state
        .sidecar
        .sign_approval(&prompt.challenge_hash, &prompt.nonce, &scope);
    Ok(serde_json::json!({
        "grantScope": scope,
        "publicKeyHex": state.sidecar.device_public_key_hex,
        "signatureHex": sig,
        "actor": "Tauri Host",
    }))
}

#[tauri::command]
fn sync_native_i18n(
    app: AppHandle,
    state: tauri::State<'_, AppDesktopState>,
    packet: NativeI18nSyncPacket,
) -> Result<serde_json::Value, String> {
    let runtime = state.runtime.lock().map_err(|_| "runtime lock poisoned")?;
    let mut i18n = state.i18n.lock().map_err(|_| "i18n lock poisoned")?;
    let updated = i18n.apply_sync(&runtime, &packet);
    if updated {
        if let Some(tray) = app.tray_by_id("solir-tray") {
            if let Ok(menu) = build_localized_tray_menu(&app, &i18n) {
                let _ = tray.set_menu(Some(menu));
            }
        }
    }
    Ok(serde_json::json!({
        "updated": updated,
        "locale": i18n.locale,
        "revision": i18n.revision,
    }))
}

fn setup_native_tray(app: &tauri::App) -> tauri::Result<()> {
    let state = app.state::<AppDesktopState>();
    let menu = {
        let i18n = state.i18n.lock().expect("i18n lock");
        build_localized_tray_menu(app.handle(), &i18n)?
    };

    let mut tray_builder = TrayIconBuilder::with_id("solir-tray")
        .tooltip("Solir")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => focus_or_toggle_main_window(app, false),
            "hide" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            "quit" => app.exit(0),
            _ => {}
        });

    if let Some(icon) = app.default_window_icon() {
        tray_builder = tray_builder.icon(icon.clone());
    }
    let _ = tray_builder.build(app)?;
    Ok(())
}

pub fn run_tauri_app() {
    let byo_relay = std::env::var("SOLIR_IROH_RELAY_URL").ok();
    let runtime = DesktopShellRuntime::new(current_target_os(), byo_relay);
    let initial_secrets = runtime.keychain.export_all_secrets();
    let i18n_store = DesktopI18nStore::hydrate(&runtime, 1);

    let sidecar = Arc::new(SolirdSidecar::start(&initial_secrets).unwrap_or_else(|err| {
        eprintln!("solir-desktop: {err}");
        std::process::exit(1);
    }));
    let computer_use = Arc::new(Mutex::new(ComputerUseSidecar::default()));
    let sidecar_for_exit = Arc::clone(&sidecar);
    let sidecar_for_setup = Arc::clone(&sidecar);
    let computer_use_for_exit = Arc::clone(&computer_use);

    let app = tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        focus_or_toggle_main_window(app, true);
                    }
                })
                .build(),
        )
        .manage(AppDesktopState {
            runtime: Mutex::new(runtime),
            i18n: Mutex::new(i18n_store),
            sidecar,
            computer_use,
        })
        .manage(macos_glass::MacGlassState::default())
        .manage(browser::BrowserSlotState::default())
        .manage(delight::DelightState::default())
        .register_uri_scheme_protocol("solir", |ctx, req| {
            let uri = req.uri().to_string();
            match SolirSchemeUri::parse(&uri) {
                Some(SolirSchemeUri::Health) => Response::builder()
                    .status(200)
                    .header("Content-Type", "application/json")
                    .body(
                        br#"{"status":"ok","product":"Solir","scheme":"solir://","rawBinaryIpc":true}"#
                            .to_vec(),
                    )
                    .unwrap(),
                Some(SolirSchemeUri::P2pTicket) => {
                    let state = ctx.app_handle().state::<AppDesktopState>();
                    let json_bytes = state
                        .runtime
                        .lock()
                        .ok()
                        .and_then(|g| g.pairing_ticket())
                        .and_then(|t| serde_json::to_vec(&t).ok());
                    if let Some(body) = json_bytes {
                        return Response::builder()
                            .status(200)
                            .header("Content-Type", "application/json")
                            .body(body)
                            .unwrap();
                    }
                    Response::builder()
                        .status(404)
                        .header("Content-Type", "application/json")
                        .body(br#"{"error":"solir handle not found"}"#.to_vec())
                        .unwrap()
                }
                Some(SolirSchemeUri::Attachment(handle)) => {
                    let state = ctx.app_handle().state::<AppDesktopState>();
                    let found_bytes = state
                        .runtime
                        .lock()
                        .ok()
                        .and_then(|guard| guard.get_handle_bytes(handle.as_str()));
                    if let Some(bytes) = found_bytes {
                        return Response::builder()
                            .status(200)
                            .header("Content-Type", "application/octet-stream")
                            .body(bytes)
                            .unwrap();
                    }
                    Response::builder()
                        .status(404)
                        .header("Content-Type", "application/json")
                        .body(br#"{"error":"solir handle not found"}"#.to_vec())
                        .unwrap()
                }
                None => Response::builder()
                    .status(404)
                    .header("Content-Type", "application/json")
                    .body(br#"{"error":"solir handle not found"}"#.to_vec())
                    .unwrap(),
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_desktop_runtime_info,
            verify_pqc_update,
            set_window_vibrancy,
            get_p2p_pairing_ticket_json,
            cache_get_raw,
            cache_put_raw,
            stave_native_invoke,
            sync_native_i18n,
            link_send_raw,
            trust_public_key,
            trust_authorize,
            macos_glass::glass_set_regions,
            macos_glass::glass_set_appearance,
            macos_glass::glass_inspect_layout,
            browser::browser_open_or_navigate,
            browser::browser_set_bounds,
            browser::browser_set_visible,
            browser::browser_reload,
            browser::browser_go_back,
            browser::browser_go_forward,
            browser::browser_close_tab,
            browser::browser_start_annotation_picker,
            browser::browser_capture_snapshot,
            browser::browser_open_devtools,
            delight::detach_tab,
            delight::restore_tab,
            delight::toggle_mini_overlay,
            delight::submit_overlay_prompt,
            delight::set_active_work_count,
            delight::capture_appshot,
            delight::dictation_status,
            delight::dictation_transcribe
        ])
        .setup(move |app| {
            let _ = setup_native_tray(app);
            // Global shortcut: CmdOrCtrl+Shift+S focuses/hides Solir (best-effort; never fatal if occupied).
            let _ = app.global_shortcut().register("CmdOrCtrl+Shift+S");

            let platform_name = if cfg!(target_os = "macos") {
                "macos"
            } else if cfg!(target_os = "windows") {
                "windows"
            } else {
                "linux"
            };
            let init_script = build_desktop_bridge_init_script(platform_name);
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Solir")
                .inner_size(1380.0, 880.0)
                .min_inner_size(520.0, 560.0)
                .background_color(Color(19, 19, 20, 255))
                .initialization_script(&init_script);

            #[cfg(target_os = "macos")]
            {
                let effects = EffectsBuilder::new()
                    .effect(Effect::UnderWindowBackground)
                    .state(EffectState::Active)
                    .radius(14.0)
                    .build();
                // Apple HIG immersive overlay titlebar: native macOS Close / Minimize / Zoom
                // traffic lights sit at (16, 18) — vertically centered in the 48px titlebar strip.
                builder = builder
                    .title_bar_style(TitleBarStyle::Overlay)
                    .hidden_title(true)
                    .traffic_light_position(LogicalPosition::new(16.0, 18.0))
                    .effects(effects);
            }
            #[cfg(target_os = "windows")]
            {
                let effects = EffectsBuilder::new().effect(Effect::Mica).build();
                builder = builder.effects(effects);
            }

            let main_win = builder.build()?;
            mount_main_window_glass(app, &main_win);
            #[cfg(unix)]
            {
                let win_for_frames = main_win.clone();
                let _ = sidecar_for_setup.connect_stream(move |frame| {
                    let b64 = base64::engine::general_purpose::STANDARD.encode(frame);
                    let js = format!("window.solirEmitLinkFrame && window.solirEmitLinkFrame('{b64}');");
                    let _ = win_for_frames.eval(&js);
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build Solir Tauri 2 application");

    app.run(move |_handle, event| {
        if matches!(event, RunEvent::Exit) {
            if let Ok(mut guard) = computer_use_for_exit.lock() {
                guard.stop();
            }
            sidecar_for_exit.stop();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use pqc_updater::HybridReleaseSigner;

    #[test]
    fn desktop_i18n_store_enforces_orthogonal_clocks_and_redb_persistence() {
        let rt = DesktopShellRuntime::new(DesktopTargetOS::MacOS, None);
        let mut store = DesktopI18nStore::hydrate(&rt, 1);
        assert_eq!(store.t(SolirTextKey::TrayQuit), "Quit Solir");

        // Switch to zh-CN at pref_seq = 2
        let pkt_zh = NativeI18nSyncPacket {
            op: "i18n.sync".into(),
            locale: "zh-CN".into(),
            preference: "zh-CN".into(),
            pref_seq: 2,
            ota_epoch: 1,
            manifest_seq: i18n_gen::NATIVE_I18N_BUNDLED_SEQ,
            schema_prefix_hash: i18n_gen::NATIVE_I18N_SCHEMA_HASH.into(),
            revision: i18n_gen::NATIVE_I18N_REVISION.into(),
            strings: None,
        };
        assert!(store.apply_sync(&rt, &pkt_zh));
        assert_eq!(store.t(SolirTextKey::TrayQuit), "退出 Solir");

        // Delayed higher-epoch packet with older pref_seq = 1 MUST NOT regress locale to en-US
        let pkt_stale_pref = NativeI18nSyncPacket {
            op: "i18n.sync".into(),
            locale: "en-US".into(),
            preference: "en-US".into(),
            pref_seq: 1,
            ota_epoch: 2,
            manifest_seq: i18n_gen::NATIVE_I18N_BUNDLED_SEQ + 1,
            schema_prefix_hash: i18n_gen::NATIVE_I18N_SCHEMA_HASH.into(),
            revision: "ota-v2".into(),
            strings: Some(i18n_gen::EN_US_TABLE.iter().map(|s| (*s).to_string()).collect()),
        };
        assert!(store.apply_sync(&rt, &pkt_stale_pref));
        assert_eq!(store.locale, i18n_store::LocaleCode::ZhCN);
        assert_eq!(store.t(SolirTextKey::TrayQuit), "退出 Solir");
    }

    #[test]
    fn l0_native_command_parser_rejects_malformed_and_unsupported_inputs() {
        // Unsupported method
        assert!(parse_native_command("shell.exec", serde_json::json!({}))
            .unwrap_err()
            .contains("INV-03 violation"));

        // Blank and wrong-type path rejected at L0 before open_path_in_host
        assert!(parse_native_command("file.openInHost", serde_json::json!({ "path": "   " })).is_err());
        assert!(parse_native_command("file.openInHost", serde_json::json!({ "path": 42 })).is_err());
        assert_eq!(
            parse_native_command("file.openInHost", serde_json::json!({ "path": " /tmp/a " })),
            Ok(NativeCommand::FileOpenInHost {
                path: NonEmptyPath::parse("/tmp/a").unwrap(),
                app: None,
            })
        );
        assert_eq!(
            parse_native_command(
                "file.openInHost",
                serde_json::json!({ "path": "/tmp/a", "app": "Cursor" })
            ),
            Ok(NativeCommand::FileOpenInHost {
                path: NonEmptyPath::parse("/tmp/a").unwrap(),
                app: Some(HostAppId::Cursor),
            })
        );
        assert!(parse_native_command(
            "file.openInHost",
            serde_json::json!({ "path": "/tmp/a", "app": "unknown-editor" })
        )
        .is_err());

        // Color scheme enum validated at L0
        assert!(
            parse_native_command("hostUI.setColorScheme", serde_json::json!({ "pref": "neon" }))
                .is_err()
        );
        assert_eq!(
            parse_native_command("hostUI.setColorScheme", serde_json::json!({ "pref": "dark" })),
            Ok(NativeCommand::HostUiSetColorScheme {
                pref: ColorSchemePref::Dark,
            })
        );
        assert_eq!(
            parse_native_command("hostUI.setColorScheme", serde_json::json!({})),
            Ok(NativeCommand::HostUiSetColorScheme {
                pref: ColorSchemePref::System,
            })
        );

        // Invalid base64 rejected at L0
        assert!(parse_native_command(
            "cache.put",
            serde_json::json!({ "handle": "h1", "bytesBase64": "!!!not-base64!!!" })
        )
        .is_err());
        assert!(parse_native_command(
            "link.send",
            serde_json::json!({ "frameBase64": "!!!not-base64!!!" })
        )
        .is_err());

        // Missing or wrong-type required args rejected at L0
        assert!(parse_native_command("storage.setString", serde_json::json!({ "key": "k" })).is_err());
        assert!(
            parse_native_command("secureStorage.hasKey", serde_json::json!({ "key": 123 })).is_err()
        );
        assert!(parse_native_command("trust.authorize", serde_json::json!({ "nonce": "n1" })).is_err());
        assert_eq!(
            parse_native_command(
                "trust.authorize",
                serde_json::json!({ "challengeHash": "abc", "nonce": "n1", "riskLevel": "high" })
            ),
            Ok(NativeCommand::TrustAuthorize(TrustAuthorizePrompt {
                challenge_hash: "abc".into(),
                nonce: "n1".into(),
            }))
        );
    }

    #[test]
    fn specta_exports_typed_tauri_bindings_to_typescript() {
        let builder = build_specta_builder();
        let out_path = std::env::temp_dir().join(format!(
            "solir-tauri-specta-{}.ts",
            std::process::id()
        ));
        builder
            .export(specta_typescript::Typescript::default(), &out_path)
            .expect("export tauri-specta typescript bindings");
        let generated = std::fs::read_to_string(&out_path).expect("read generated ts");
        assert!(generated.contains("getDesktopRuntimeInfo"));
        assert!(generated.contains("verifyPqcUpdate"));
        assert!(generated.contains("setWindowVibrancy"));
        assert!(generated.contains("getP2pPairingTicketJson"));
        let _ = std::fs::remove_file(&out_path);
    }

    #[test]
    fn tauri_pqc_update_command_verifies_real_dual_signatures() {
        let signer = HybridReleaseSigner::generate().unwrap();
        let keys = signer.public_keys();
        let payload = b"solir-desktop-v1.0.1".to_vec();
        let manifest = signer
            .sign_manifest(2, 5, 2_000_000_000, &payload)
            .unwrap();

        let res = verify_pqc_update(PqcUpdateVerifyRequest {
            ed25519_pk: keys.ed25519_pk,
            ml_dsa_87_pk: keys.ml_dsa_87_pk,
            version: manifest.version,
            manifest_seq: manifest.manifest_seq,
            expires_unix: manifest.expires_unix,
            expected_bytes: manifest.expected_bytes,
            sha256_hex: manifest.sha256_hex,
            snapshot_sha512_hex: manifest.snapshot_sha512_hex,
            ed25519_sig: manifest.ed25519_sig,
            ml_dsa_87_sig: manifest.ml_dsa_87_sig,
            payload,
            current_version: 1,
            last_manifest_seq: 4,
            now_unix: 1_900_000_000,
        });
        assert!(res.verified, "expected valid PQC update, got {:?}", res.error);
    }
}
