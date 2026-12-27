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
mod native_commands;
mod native_wait;
mod placement;
mod runtime_commands;
pub mod sidecar;
mod thread_links;
mod workspace_menu;

use std::sync::{Arc, Mutex};

use tauri::ipc::{InvokeBody, Request, Response as IpcResponse};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::window::{Color, Effect, EffectState, EffectsBuilder};
use tauri::{
    http::Response, AppHandle, LogicalPosition, Manager, RunEvent, TitleBarStyle, WebviewUrl,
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

pub use runtime_commands::{
    build_specta_builder, PqcUpdateVerifyRequest, PqcUpdateVerifyResult, RuntimeInfoResponse,
};

struct AppDesktopState {
    runtime: Mutex<DesktopShellRuntime>,
    i18n: Mutex<DesktopI18nStore>,
    sidecar: Arc<SolirdSidecar>,
    computer_use: Arc<Mutex<ComputerUseSidecar>>,
}

impl AppDesktopState {
    fn lock_runtime(&self) -> Result<std::sync::MutexGuard<'_, DesktopShellRuntime>, String> {
        self.runtime
            .lock()
            .map_err(|_| "runtime lock poisoned".to_string())
    }

    fn lock_computer_use(&self) -> Result<std::sync::MutexGuard<'_, ComputerUseSidecar>, String> {
        self.computer_use
            .lock()
            .map_err(|_| "computer_use lock poisoned".to_string())
    }
}

#[tauri::command]
fn cache_get_raw(
    handle: String,
    state: tauri::State<'_, AppDesktopState>,
) -> Result<IpcResponse, String> {
    let guard = state.lock_runtime()?;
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
    let mut guard = state.lock_runtime()?;
    guard.put_handle_bytes(&handle, bytes)?;
    Ok(len)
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
    let runtime = state.lock_runtime()?;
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
        runtime_commands::get_desktop_runtime_info,
        runtime_commands::verify_pqc_update,
        runtime_commands::set_window_vibrancy,
        runtime_commands::get_p2p_pairing_ticket_json,
        cache_get_raw,
        cache_put_raw,
        file_copy::save_workspace_copy,
        thread_links::take_thread_link,
        native_commands::stave_native_invoke,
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

            let main_win = placement::build_main(builder, placement::initial(app), bg)?;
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
}
