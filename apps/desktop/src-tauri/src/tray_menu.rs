mod entries;

#[cfg(target_os = "macos")]
use std::ffi::{c_char, c_void, CStr, CString};
#[cfg(target_os = "macos")]
use std::sync::OnceLock;

use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager};

use crate::AppDesktopState;
pub use entries::{
    build_tray_menu_entries, format_tray_badge, RawTraySession, TrayMenuEntry, TraySnapshot,
};
use entries::{
    ITEM_HIDE, ITEM_NEW_CHAT, ITEM_OPEN_APPROVALS, ITEM_OPEN_SETTINGS, ITEM_QUICK_PROMPT,
    ITEM_QUIT, ITEM_SESSION_PREFIX, ITEM_SHOW,
};

const TRAY_ID: &str = "solir-tray";

#[cfg(target_os = "macos")]
static TRAY_APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

#[cfg(target_os = "macos")]
extern "C" {
    fn solir_macos_tray_apply_menu(
        status_item_ptr: *const c_void,
        entries_json_ptr: *const c_char,
        callback: extern "C" fn(*const c_char),
    );
}

#[cfg(target_os = "macos")]
extern "C" fn macos_tray_action_callback(item_id_ptr: *const c_char) {
    if item_id_ptr.is_null() {
        return;
    }
    let Ok(item_id) = unsafe { CStr::from_ptr(item_id_ptr) }.to_str() else {
        return;
    };
    let Some(app) = TRAY_APP_HANDLE.get() else {
        return;
    };
    dispatch_tray_action(app, item_id);
}

fn with_tray_on_main_thread(
    app: &AppHandle,
    badge: String,
    apply: impl FnOnce(&AppHandle, &tauri::tray::TrayIcon) + Send + 'static,
) -> Result<(), String> {
    let app_handle = app.clone();
    app.run_on_main_thread(move || {
        let Some(tray) = app_handle.tray_by_id(TRAY_ID) else {
            return;
        };
        if let Err(err) = tray.set_title(Some(&badge)) {
            eprintln!("Tray title update failed: {err}");
        }
        apply(&app_handle, &tray);
    })
    .map_err(|err| err.to_string())
}

#[cfg(target_os = "macos")]
fn apply_menu_to_tray(
    app: &AppHandle,
    badge: String,
    entries: Vec<TrayMenuEntry>,
) -> Result<(), String> {
    let json = serde_json::to_string(&entries).map_err(|err| err.to_string())?;
    let json_cstr = CString::new(json).map_err(|err| err.to_string())?;
    with_tray_on_main_thread(app, badge, move |_, tray| {
        let apply_res = tray.with_inner_tray_icon(move |inner| {
            let Some(status_item) = inner.ns_status_item() else {
                return;
            };
            unsafe {
                solir_macos_tray_apply_menu(
                    objc2::rc::Retained::as_ptr(&status_item).cast::<c_void>(),
                    json_cstr.as_ptr(),
                    macos_tray_action_callback,
                );
            }
        });
        if let Err(err) = apply_res {
            eprintln!("Tray menu apply failed: {err}");
        }
    })
}

#[cfg(not(target_os = "macos"))]
fn build_tauri_menu(
    app: &AppHandle,
    entries: &[TrayMenuEntry],
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};

    let menu = Menu::new(app)?;
    for entry in entries {
        if entry.separator {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
            continue;
        }
        let accel = if entry.shortcut_key.is_empty() {
            None
        } else {
            Some(format!("CmdOrCtrl+{}", entry.shortcut_key.to_uppercase()))
        };
        if entry.checked {
            let item = CheckMenuItem::with_id(
                app,
                &entry.item_id,
                &entry.label,
                entry.enabled,
                true,
                accel.as_deref(),
            )?;
            menu.append(&item)?;
            continue;
        }
        let item = MenuItem::with_id(
            app,
            &entry.item_id,
            &entry.label,
            entry.enabled,
            accel.as_deref(),
        )?;
        menu.append(&item)?;
    }
    Ok(menu)
}

#[cfg(not(target_os = "macos"))]
fn apply_menu_to_tray(
    app: &AppHandle,
    badge: String,
    entries: Vec<TrayMenuEntry>,
) -> Result<(), String> {
    with_tray_on_main_thread(app, badge, move |app_handle, tray| {
        match build_tauri_menu(app_handle, &entries) {
            Ok(menu) => {
                if let Err(err) = tray.set_menu(Some(menu)) {
                    eprintln!("Tray menu update failed: {err}");
                }
            }
            Err(err) => eprintln!("Tray menu build failed: {err}"),
        }
    })
}

pub fn refresh_tray(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppDesktopState>();
    let snapshot = state
        .tray_snapshot
        .lock()
        .map_err(|_| "tray snapshot lock poisoned".to_string())?
        .clone();
    let entries = {
        let i18n = state
            .i18n
            .lock()
            .map_err(|_| "i18n lock poisoned".to_string())?;
        build_tray_menu_entries(&i18n, &snapshot)
    };
    let badge = format_tray_badge(snapshot.active_runs, snapshot.pending_approvals);
    apply_menu_to_tray(app, badge, entries)
}

pub fn update_tray_snapshot(
    app: &AppHandle,
    active_runs: u32,
    pending_approvals: u32,
    raw_sessions: Vec<RawTraySession>,
) -> Result<(), String> {
    let next = TraySnapshot::from_raw(active_runs, pending_approvals, raw_sessions);
    {
        let state = app.state::<AppDesktopState>();
        let mut guard = state
            .tray_snapshot
            .lock()
            .map_err(|_| "tray snapshot lock poisoned".to_string())?;
        if *guard == next {
            return Ok(());
        }
        *guard = next;
    }
    refresh_tray(app)
}

pub fn dispatch_tray_action(app: &AppHandle, item_id: &str) {
    if item_id == ITEM_SHOW {
        crate::focus_or_toggle_main_window(app, false);
        return;
    }
    if item_id == ITEM_HIDE {
        if let Some(window) = app.get_window("main") {
            if let Err(err) = window.hide() {
                eprintln!("Hide main window failed: {err}");
            }
        }
        return;
    }
    if item_id == ITEM_QUIT {
        app.exit(0);
        return;
    }
    if item_id == ITEM_QUICK_PROMPT {
        let handle = app.clone();
        if let Err(err) = app.run_on_main_thread(move || {
            if let Err(toggle_err) = crate::delight::toggle_overlay_window(&handle) {
                eprintln!("Toggle mini overlay failed: {toggle_err}");
            }
        }) {
            eprintln!("Schedule mini overlay failed: {err}");
        }
        return;
    }
    if item_id == ITEM_NEW_CHAT {
        crate::focus_or_toggle_main_window(app, false);
        crate::delight::menu_action(app, "solir-new-thread");
        return;
    }
    if item_id == ITEM_OPEN_APPROVALS {
        crate::focus_or_toggle_main_window(app, false);
        crate::delight::menu_action(app, "solir-open-approvals");
        return;
    }
    if item_id == ITEM_OPEN_SETTINGS {
        crate::focus_or_toggle_main_window(app, false);
        crate::delight::menu_action(app, "solir-open-settings");
        return;
    }
    if let Some(session_id) = item_id.strip_prefix(ITEM_SESSION_PREFIX) {
        crate::thread_links::open_session(app, session_id);
    }
}

pub fn setup_native_tray(app: &tauri::App) -> tauri::Result<()> {
    let state = app.state::<AppDesktopState>();
    let entries = {
        let i18n = state.i18n.lock().expect("i18n lock");
        #[cfg(target_os = "macos")]
        crate::browser::localize(app.handle(), &i18n)?;
        let snapshot = state.tray_snapshot.lock().expect("tray snapshot lock");
        build_tray_menu_entries(&i18n, &snapshot)
    };

    #[cfg(target_os = "macos")]
    {
        let _ = TRAY_APP_HANDLE.set(app.handle().clone());
    }

    let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID).tooltip("Solir");

    #[cfg(target_os = "macos")]
    {
        tray_builder = tray_builder.icon_templated(crate::MACOS_TRAY_TEMPLATE_ICON);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let menu = build_tauri_menu(app.handle(), &entries)?;
        tray_builder = tray_builder
            .menu(&menu)
            .on_menu_event(|app, event| dispatch_tray_action(app, event.id.as_ref()));
        if let Some(icon) = app.default_window_icon() {
            tray_builder = tray_builder.icon(icon.clone());
        }
    }

    let _tray = tray_builder.build(app)?;

    #[cfg(target_os = "macos")]
    if let Err(err) = apply_menu_to_tray(app.handle(), String::new(), entries) {
        eprintln!("Initial tray menu setup failed: {err}");
    }
    Ok(())
}

#[cfg(test)]
#[path = "tests/tray_menu.rs"]
mod tests;
