mod host;

use super::{AppDesktopState, ColorSchemePref, ComputerUseSidecar, NonEmptyPath};
use host::{open_path_in_host, pick_directory_dialog, HostAppId};
use serde::Deserialize;
use std::collections::HashMap;
use tauri::Theme;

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
            let mut guard = state.lock_runtime()?;
            let evicted = guard.evict_handle_bytes(&handle);
            Ok(serde_json::json!({ "ok": true, "evicted": evicted }))
        }
        NativeCommand::StorageGetString { key } => {
            let guard = state.lock_runtime()?;
            let val = guard.kv_get(&key)?;
            Ok(serde_json::json!({ "ok": true, "value": val }))
        }
        NativeCommand::StorageSetString { key, value } => {
            let guard = state.lock_runtime()?;
            guard.kv_set(&key, &value)?;
            Ok(serde_json::json!({ "ok": true }))
        }
        NativeCommand::StorageRemove { key } => {
            let guard = state.lock_runtime()?;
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
            let mut guard = state.lock_computer_use()?;
            serde_json::to_value(guard.status()).map_err(|e| e.to_string())
        }
        NativeCommand::ComputerUseSetEnabled { enabled } => {
            let (status, active, sock, bin) = {
                let mut guard = state.lock_computer_use()?;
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
            let mut guard = state.lock_computer_use()?;
            serde_json::to_value(guard.request_permissions()).map_err(|e| e.to_string())
        }
        NativeCommand::SecureStorageHasKey { key } => {
            let guard = state.lock_runtime()?;
            let exists = guard.keychain.has_key(&key)?;
            Ok(serde_json::json!({ "ok": true, "exists": exists }))
        }
        NativeCommand::SecureStorageSetSecret { key, value } => {
            {
                let guard = state.lock_runtime()?;
                guard.keychain.set_secret(&key, &value)?;
            }
            let mut set_map = HashMap::new();
            set_map.insert(key, value);
            state.sidecar.sync_secrets(&set_map, &[])?;
            Ok(serde_json::json!({ "ok": true }))
        }
        NativeCommand::SecureStorageDeleteSecret { key } => {
            {
                let guard = state.lock_runtime()?;
                guard.keychain.delete_secret(&key)?;
            }
            state.sidecar.sync_secrets(&HashMap::new(), &[key])?;
            Ok(serde_json::json!({ "ok": true }))
        }
        NativeCommand::HostUiSetColorScheme { pref } => {
            let mut guard = state.lock_runtime()?;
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
            let mut runtime = state.lock_runtime()?;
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
pub(super) async fn stave_native_invoke(
    webview: tauri::Webview,
    method: String,
    args: serde_json::Value,
    state: tauri::State<'_, AppDesktopState>,
) -> Result<serde_json::Value, String> {
    let cmd = parse_native_command(&method, args)?;
    execute_native_command(&webview.window(), &state, cmd).await
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
