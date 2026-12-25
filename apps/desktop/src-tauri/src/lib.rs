mod app_frame;
mod approval;
pub mod bridge;
pub mod browser;
pub mod delight;
mod file_copy;
pub mod i18n_gen;
pub mod i18n_store;
pub mod macos_glass;
mod media;
mod placement;
pub mod sidecar;
mod thread_links;
mod workspace_menu;

use std::collections::HashMap;
use std::process::Command;
use std::sync::{Arc, Mutex};

use pqc_updater::{verify_pqc_update_bundle, HybridPublicKeySet, TufTargetManifest};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::ipc::{InvokeBody, Request, Response as IpcResponse};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::window::{Color, Effect, EffectState, EffectsBuilder};
use tauri::{
    http::Response, AppHandle, LogicalPosition, Manager, RunEvent, Theme, TitleBarStyle,
    WebviewUrl, WebviewWindowBuilder,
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
        supported_methods: SUPPORTED_NATIVE_METHODS
            .iter()
            .map(|s| (*s).to_string())
            .collect(),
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
fn set_window_vibrancy(window: tauri::Window, enabled: bool) -> Result<bool, String> {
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
        window
            .set_effects(Some(effects))
            .map_err(|e| e.to_string())?;
        Ok(true)
    }
    #[cfg(target_os = "windows")]
    {
        let effects = EffectsBuilder::new().effect(Effect::Mica).build();
        window
            .set_effects(Some(effects))
            .map_err(|e| e.to_string())?;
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

#[tauri::command]
fn cache_get_raw(
    handle: String,
    state: tauri::State<'_, AppDesktopState>,
) -> Result<IpcResponse, String> {
    let guard = state
        .runtime
        .lock()
        .map_err(|_| "runtime lock poisoned".to_string())?;
    let bytes = guard.get_handle_bytes(&handle).unwrap_or_default();
    Ok(IpcResponse::new(bytes))
}

#[tauri::command]
fn cache_put_raw(
    request: Request<'_>,
    state: tauri::State<'_, AppDesktopState>,
) -> Result<usize, String> {
    let handle = request
        .headers()
        .get("x-solir-handle")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "missing x-solir-handle header".to_string())?
        .to_string();
    let bytes = match request.body() {
        InvokeBody::Raw(raw) => raw.clone(),
        InvokeBody::Json(_) => {
            return Err(
                "INV-08 violation: cache_put_raw requires Raw Binary ArrayBuffer body".to_string(),
            );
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

fn host_open_command(target_path: &NonEmptyPath, app: Option<HostAppId>) -> Command {
    let path_str = target_path.as_str();
    #[cfg(target_os = "macos")]
    let cmd = {
        let mut c = Command::new("/usr/bin/open");
        if let Some(app_name) = app.and_then(HostAppId::macos_app_name) {
            c.args(["-a", app_name]);
        } else if std::path::Path::new(path_str).is_dir() {
            c.args(["-a", "Finder"]);
        } else {
            c.arg("-R");
        }
        c.arg(path_str);
        c
    };
    #[cfg(target_os = "windows")]
    let cmd = {
        let mut c = match app.and_then(HostAppId::cli_bin) {
            Some(bin) => Command::new(bin),
            None => Command::new("explorer"),
        };
        if matches!(app, None | Some(HostAppId::Finder)) && !std::path::Path::new(path_str).is_dir()
        {
            c.arg("/select,");
        }
        c.arg(path_str);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let cmd = {
        let mut c = match app.and_then(HostAppId::cli_bin) {
            Some(bin) => Command::new(bin),
            None => Command::new("xdg-open"),
        };
        let path = std::path::Path::new(path_str);
        if app.and_then(HostAppId::cli_bin).is_none() && !path.is_dir() {
            c.arg(path.parent().unwrap_or(path));
        } else {
            c.arg(path);
        }
        c
    };
    cmd
}

fn open_path_in_host(target_path: &NonEmptyPath, app: Option<HostAppId>) -> Result<(), String> {
    let mut cmd = host_open_command(target_path, app);
    let status = cmd
        .status()
        .map_err(|e| format!("file.openInHost failed: {e}"))?;
    if !status.success() {
        return Err(format!("file.openInHost failed: {status}"));
    }
    Ok(())
}

async fn pick_directory_dialog(window: &tauri::Window, title: Option<String>) -> Option<String> {
    let mut picker = rfd::AsyncFileDialog::new()
        .set_parent(window)
        .set_can_create_directories(true);
    if let Some(title) = title {
        picker = picker.set_title(title);
    }
    let folder = picker.pick_folder().await?;
    folder.path().to_str().map(str::to_owned)
}

#[derive(Deserialize)]
struct HandleArgs {
    handle: String,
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
struct SetEnabledArgs {
    enabled: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum NativeCommand {
    CacheEvict {
        handle: String,
    },
    StorageGetString {
        key: String,
    },
    StorageSetString {
        key: String,
        value: String,
    },
    StorageRemove {
        key: String,
    },
    FilePickDirectory {
        title: Option<String>,
    },
    FileOpenInHost {
        path: NonEmptyPath,
        app: Option<HostAppId>,
    },
    ComputerUseStatus,
    ComputerUseSetEnabled {
        enabled: bool,
    },
    ComputerUseRequestPermissions,
    SecureStorageHasKey {
        key: String,
    },
    SecureStorageSetSecret {
        key: String,
        value: String,
    },
    SecureStorageDeleteSecret {
        key: String,
    },
    HostUiSetColorScheme {
        pref: ColorSchemePref,
    },
    HostUiCopyToClipboard {
        text: String,
    },
    HostUiNotify {
        title: String,
        body: String,
    },
}

fn parse_args<T: serde::de::DeserializeOwned>(
    method: &str,
    args: serde_json::Value,
) -> Result<T, String> {
    serde_json::from_value(args).map_err(|e| format!("invalid args for {method}: {e}"))
}

fn parse_native_command(method: &str, args: serde_json::Value) -> Result<NativeCommand, String> {
    match method {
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
        _ => Err(format!(
            "INV-03 violation: unsupported native method {method}"
        )),
    }
}

async fn execute_native_command(
    window: &tauri::Window,
    state: &AppDesktopState,
    cmd: NativeCommand,
) -> Result<serde_json::Value, String> {
    match cmd {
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
            let selected = pick_directory_dialog(window, title).await;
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
            let mut runtime = state.runtime.lock().map_err(|_| "runtime lock poisoned")?;
            runtime.copy_to_clipboard(text)?;
            Ok(serde_json::json!({ "ok": true }))
        }
        NativeCommand::HostUiNotify { title, body } => {
            notify_rust::Notification::new()
                .appname("Solir")
                .summary(&title)
                .body(&body)
                .show()
                .map_err(|e| e.to_string())?;
            Ok(serde_json::json!({ "ok": true }))
        }
    }
}

#[tauri::command]
async fn stave_native_invoke(
    webview: tauri::Webview,
    method: String,
    args: serde_json::Value,
    state: tauri::State<'_, AppDesktopState>,
) -> Result<serde_json::Value, String> {
    let cmd = parse_native_command(&method, args)?;
    execute_native_command(&webview.window(), &state, cmd).await
}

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

fn mount_main_window_glass(app: &tauri::App, main_win: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        if let Ok(ns_view_ptr) = main_win.ns_view() {
            let _ = unsafe {
                app.state::<macos_glass::MacGlassState>()
                    .ensure_mounted(ns_view_ptr)
            };
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, main_win);
    }
}

fn focus_or_toggle_main_window(app: &AppHandle, toggle_if_focused: bool) {
    if let Some(window) = app.get_window("main") {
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
    let show_item = MenuItem::with_id(
        app,
        "show",
        store.t(SolirTextKey::TrayShow),
        true,
        None::<&str>,
    )?;
    let hide_item = MenuItem::with_id(
        app,
        "hide",
        store.t(SolirTextKey::TrayHide),
        true,
        None::<&str>,
    )?;
    let quit_item = MenuItem::with_id(
        app,
        "quit",
        store.t(SolirTextKey::TrayQuit),
        true,
        None::<&str>,
    )?;
    Menu::with_items(app, &[&show_item, &hide_item, &quit_item])
}

#[tauri::command]
fn link_send_raw(
    webview: tauri::Webview,
    req: Request<'_>,
    state: tauri::State<'_, AppDesktopState>,
) -> Result<(), String> {
    let bytes: &[u8] = match req.body() {
        InvokeBody::Raw(b) => b.as_slice(),
        InvokeBody::Json(_) => return Err("link_send_raw requires Raw Binary ArrayBuffer".into()),
    };
    state.sidecar.send_frame(&webview, bytes)
}

#[tauri::command]
fn trust_public_key(state: tauri::State<'_, AppDesktopState>) -> String {
    state.sidecar.device_public_key_hex.clone()
}

#[tauri::command]
fn trust_authorize(
    webview: tauri::Webview,
    state: tauri::State<'_, AppDesktopState>,
    prompt: approval::Prompt,
    scope: approval::Scope,
) -> Result<serde_json::Value, String> {
    state.sidecar.authorize(webview.label(), prompt, scope)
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
        #[cfg(target_os = "macos")]
        browser::localize(&app, &i18n).map_err(|error| error.to_string())?;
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
        #[cfg(target_os = "macos")]
        browser::localize(app.handle(), &i18n)?;
        build_localized_tray_menu(app.handle(), &i18n)?
    };

    let mut tray_builder = TrayIconBuilder::with_id("solir-tray")
        .tooltip("Solir")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => focus_or_toggle_main_window(app, false),
            "hide" => {
                if let Some(window) = app.get_window("main") {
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
    let i18n_store = DesktopI18nStore::hydrate(&runtime, 1);

    let sidecar = Arc::new(
        SolirdSidecar::start(Arc::clone(&runtime.keychain)).unwrap_or_else(|err| {
            eprintln!("solir-desktop: {err}");
            std::process::exit(1);
        }),
    );
    let computer_use = Arc::new(Mutex::new(ComputerUseSidecar::default()));
    let sidecar_for_exit = Arc::clone(&sidecar);
    let computer_use_for_exit = Arc::clone(&computer_use);

    let dispatch: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
        get_desktop_runtime_info,
        verify_pqc_update,
        set_window_vibrancy,
        get_p2p_pairing_ticket_json,
        cache_get_raw,
        cache_put_raw,
        file_copy::save_workspace_copy,
        thread_links::take_thread_link,
        stave_native_invoke,
        sync_native_i18n,
        link_send_raw,
        trust_public_key,
        trust_authorize,
        macos_glass::glass_set_regions,
        macos_glass::glass_set_appearance,
        macos_glass::glass_inspect_layout,
        browser::browser_invoke,
        delight::detach_tab,
        delight::detached_target,
        delight::detached_bound,
        delight::restore_tab,
        delight::toggle_mini_overlay,
        delight::submit_overlay_prompt,
        delight::report_work,
        delight::report_dirty,
        delight::answer_close,
        delight::update_tray,
        media::capture_appshot,
        media::dictation_status,
        media::dictation_dictionary,
        media::dictation_transcribe,
        media::dictation_start,
        media::dictation_stop
    ];
    let bg = placement::background_launch();
    let app_builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let app_builder = app_builder.activate_ignoring_other_apps(!bg);
    let app = app_builder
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
        .manage(thread_links::Pending::default())
        .manage(media::MediaState::default())
        .register_uri_scheme_protocol("solir-mcp", |ctx, req| app_frame::serve(ctx.webview_label(),req))
        .register_uri_scheme_protocol("solir", |ctx, req| {
            if !delight::trusted(ctx.webview_label()) {
                return Response::builder().status(403).body(Vec::new()).unwrap();
            }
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
        .invoke_handler(move |invoke| {
            let view=invoke.message.webview_ref();
            if !delight::trusted(view.label()) || view.window().label()!=view.label() {
                invoke.resolver.reject("Unauthorized webview");
                return true;
            }
            dispatch(invoke)
        })
        .on_window_event(delight::window_event)
        .on_menu_event(|app,event|workspace_menu::dispatch(app,event.id.as_ref()))
        .menu(workspace_menu::build)
        .setup(move |app| {
            if !bg {
                let _ = setup_native_tray(app);
                let _ = app.global_shortcut().register("CmdOrCtrl+Shift+S");
            }

            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Solir")
                .inner_size(1380.0, 880.0)
                .min_inner_size(520.0, 560.0)
                .background_color(Color(19, 19, 20, 255))
                .profile_identifier(delight::profile("canvas"))
                .on_navigation(delight::canvas_navigation)
                .on_new_window(|_,_|tauri::webview::NewWindowResponse::Deny)
                .initialization_script(delight::init_script(cfg!(target_os="macos")));

            #[cfg(target_os = "macos")]
            {
                let effects = EffectsBuilder::new()
                    .effect(Effect::UnderWindowBackground)
                    .state(EffectState::Active)
                    .radius(14.0)
                    .build();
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

            let initial = placement::initial(app);
            if let Some(frame) = initial {
                if bg {
                    builder = builder
                        .inner_size(frame.width, frame.height)
                        .position(frame.x, frame.y)
                        .focused(false);
                } else {
                    builder = builder.position(frame.x, frame.y).visible(false);
                }
            }
            let main_win = builder.build()?;
            if let Some(frame) = initial {
                main_win.set_size(tauri::LogicalSize::new(frame.width, frame.height))?;
                main_win.set_position(LogicalPosition::new(frame.x, frame.y))?;
                if !bg {
                    main_win.show()?;
                }
            }
            mount_main_window_glass(app, &main_win);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build Solir Tauri 2 application");

    #[cfg(target_os = "macos")]
    if bg {
        let _ = app
            .handle()
            .set_activation_policy(tauri::ActivationPolicy::Accessory);
    }

    app.run(move |handle, event| {
        #[cfg(target_os = "macos")]
        if let RunEvent::Opened { ref urls } = event {
            thread_links::opened(handle, urls);
        }
        if let RunEvent::ExitRequested { ref api, .. } = event {
            if delight::guard_exit(handle) {
                api.prevent_exit();
            } else if let Err(err) = placement::save(handle) {
                eprintln!("Window placement: {err}");
            }
        }
        if matches!(event, RunEvent::Resumed) {
            if let Err(err) = sidecar_for_exit.system_wake() {
                eprintln!("Wake failed: {err}");
            }
        }
        if matches!(event, RunEvent::Exit) {
            handle.state::<media::MediaState>().stop_all();
            handle.state::<macos_glass::MacGlassState>().unmount();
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
        assert_eq!(
            store.t(SolirTextKey::TrayQuit),
            i18n_gen::ZH_CN_TABLE[SolirTextKey::TrayQuit as usize]
        );

        let pkt_stale_pref = NativeI18nSyncPacket {
            op: "i18n.sync".into(),
            locale: "en-US".into(),
            preference: "en-US".into(),
            pref_seq: 1,
            ota_epoch: 2,
            manifest_seq: i18n_gen::NATIVE_I18N_BUNDLED_SEQ + 1,
            schema_prefix_hash: i18n_gen::NATIVE_I18N_SCHEMA_HASH.into(),
            revision: "ota-v2".into(),
            strings: Some(
                i18n_gen::EN_US_TABLE
                    .iter()
                    .map(|s| (*s).to_string())
                    .collect(),
            ),
        };
        assert!(store.apply_sync(&rt, &pkt_stale_pref));
        assert_eq!(store.locale, i18n_store::LocaleCode::ZhCN);
        assert_eq!(
            store.t(SolirTextKey::TrayQuit),
            i18n_gen::ZH_CN_TABLE[SolirTextKey::TrayQuit as usize]
        );
    }

    #[test]
    fn l0_native_command_parser_rejects_malformed_and_unsupported_inputs() {
        assert!(parse_native_command("shell.exec", serde_json::json!({}))
            .unwrap_err()
            .contains("INV-03 violation"));

        assert!(
            parse_native_command("file.openInHost", serde_json::json!({ "path": "   " })).is_err()
        );
        assert!(
            parse_native_command("file.openInHost", serde_json::json!({ "path": 42 })).is_err()
        );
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

        assert!(parse_native_command(
            "hostUI.setColorScheme",
            serde_json::json!({ "pref": "neon" })
        )
        .is_err());
        assert_eq!(
            parse_native_command(
                "hostUI.setColorScheme",
                serde_json::json!({ "pref": "dark" })
            ),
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

        for dedicated in [
            "link.send",
            "link.onFrame",
            "cache.get",
            "cache.put",
            "trust.publicKey",
        ] {
            assert!(parse_native_command(
                dedicated,
                serde_json::json!({
                    "handle": "h1","bytesBase64":"AQID","frameBase64":"AQID"
                })
            )
            .is_err());
        }

        assert!(
            parse_native_command("storage.setString", serde_json::json!({ "key": "k" })).is_err()
        );
        assert!(
            parse_native_command("secureStorage.hasKey", serde_json::json!({ "key": 123 }))
                .is_err()
        );
        assert!(parse_native_command(
            "trust.authorize",
            serde_json::json!({ "nonce": "n1", "challengeHash": "abc", "scope": "once" })
        )
        .is_err());
    }

    #[test]
    fn specta_exports_typed_tauri_bindings_to_typescript() {
        let builder = build_specta_builder();
        let out_path =
            std::env::temp_dir().join(format!("solir-tauri-specta-{}.ts", std::process::id()));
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
        let manifest = signer.sign_manifest(2, 5, 2_000_000_000, &payload).unwrap();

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
        assert!(
            res.verified,
            "expected valid PQC update, got {:?}",
            res.error
        );
    }
}
