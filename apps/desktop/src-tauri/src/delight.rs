mod binding;

use crate::native_wait::Receipt;
use binding::Binding;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Webview, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const TAB_ID_LIMIT: usize = 4096;

type Result<T> = std::result::Result<T, String>;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    tab_id: String,
    kind: String,
    title: String,
    session_id: String,
    project_id: Option<String>,
    target_id: Option<String>,
}

struct Detached {
    target: Target,
    binding: Binding,
}

#[derive(Default)]
pub struct DelightState {
    detached: Mutex<HashMap<String, Detached>>,
    work: Mutex<Work>,
}

#[derive(Default)]
struct Work {
    dirty: std::collections::HashSet<String>,
    runs: u32,
    ptys: u32,
    seq: u64,
    pending: Option<(u64, String, Action)>,
    quitting: bool,
}

#[derive(Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Action {
    Quit,
    Close,
    Reload,
}

fn detached_label(id: &str) -> String {
    format!("detached-{}", hex::encode(id))
}

fn emit(app: &AppHandle, label: &str, event: &str, payload: serde_json::Value) -> Result<()> {
    let view = app.get_webview(label).ok_or("Canvas not available")?;
    view.eval(format!(
        "window.dispatchEvent(new CustomEvent('solir:{event}',{{detail:{payload}}}))"
    ))
    .map_err(|e| e.to_string())
}

fn host_event(app: &AppHandle, payload: serde_json::Value) -> Result<()> {
    emit(app, "main", "host-event", payload)
}

pub fn trusted(label: &str) -> bool {
    matches!(label, "main" | "mini-overlay") || label.starts_with("detached-")
}

pub fn canvas_navigation(url: &tauri::Url) -> bool {
    canvas_url(url) || crate::app_frame::resource(url)
}

pub fn canvas_url(url: &tauri::Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    match (url.scheme(), host, url.port()) {
        ("tauri", "localhost", None) | ("http" | "https", "tauri.localhost", None) => true,
        ("http", "127.0.0.1", Some(5173)) => cfg!(not(feature = "custom-protocol")),
        _ => false,
    }
}

fn profile_for(home: &std::path::Path, scope: &str) -> [u8; 16] {
    use sha2::{Digest, Sha256};
    let digest = Sha256::new()
        .chain_update(scope)
        .chain_update([0])
        .chain_update(home.as_os_str().as_encoded_bytes())
        .finalize();
    let mut id = [0; 16];
    id.copy_from_slice(&digest[..16]);
    id
}

pub fn profile(scope: &str) -> [u8; 16] {
    let home = crate::sidecar::resolve_solir_home();
    profile_for(&home.canonicalize().unwrap_or(home), scope)
}

pub fn init_script(glass: bool) -> String {
    format!(
        "window.solirHost='tauri-2';window.solirPlatform='{}';window.solirGlass={glass};",
        std::env::consts::OS
    )
}

fn canvas_window<'a>(
    app: &'a AppHandle,
    label: &str,
    page: &str,
    width: f64,
    height: f64,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .profile_identifier(profile("canvas"))
        .on_navigation(canvas_navigation)
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .initialization_script(init_script(false))
        .inner_size(width, height);
    if let Some((x, y)) = crate::placement::child_origin(width, height) {
        return builder.position(x, y).focused(false);
    }
    builder
}

fn detachable(target: &Target) -> bool {
    if target.kind == "conversation" {
        return !target.session_id.is_empty()
            && target.tab_id == format!("thread-{}", target.session_id)
            && target.target_id.is_none()
            && target.session_id.len() <= crate::thread_links::SESSION_ID_LIMIT
            && target
                .session_id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c));
    }
    !target.tab_id.starts_with("thread-")
        && matches!(
            target.kind.as_str(),
            "terminal" | "files" | "diff" | "browser"
        )
}

#[tauri::command]
pub async fn detach_tab(app: AppHandle, webview: Webview, target: Target) -> Result<bool> {
    if webview.label() != "main"
        || target.tab_id.is_empty()
        || target.tab_id.len() > TAB_ID_LIMIT
        || !detachable(&target)
    {
        return Err("Invalid detached target".into());
    }
    let label = detached_label(&target.tab_id);
    let state = app.state::<DelightState>();
    if let Some(win) = app.get_window(&label) {
        if !state
            .detached
            .lock()
            .map_err(|e| e.to_string())?
            .get(&label)
            .is_some_and(|tab| tab.binding.bound())
        {
            return Ok(false);
        }
        if !crate::placement::background_launch() {
            win.set_focus().map_err(|e| e.to_string())?;
        }
        return Ok(true);
    }
    let title = target.title.clone();
    let (binding, id, rx) = Binding::reserve();
    {
        let mut items = state.detached.lock().map_err(|e| e.to_string())?;
        if items.contains_key(&label) {
            return Ok(false);
        }
        items.insert(label.clone(), Detached { target, binding });
    }
    let page = format!("index.html?detached=1&binding={id}");
    let build = canvas_window(&app, &label, &page, 960.0, 680.0)
        .title(title)
        .visible(false)
        .build();
    let window = build.map_err(|err| {
        if let Ok(mut items) = state.detached.lock() {
            if items
                .get(&label)
                .is_some_and(|tab| tab.binding.matches(&id))
            {
                items.remove(&label);
            }
        }
        err.to_string()
    })?;
    let receipt =
        tauri::async_runtime::spawn_blocking(move || Receipt::DetachedTab.receive(rx)).await;
    let confirmed = matches!(receipt, Ok(Ok(true)));
    let Some(ready) = state
        .detached
        .lock()
        .map_err(|e| e.to_string())?
        .get_mut(&label)
        .and_then(|tab| tab.binding.complete(&id, confirmed))
    else {
        return Ok(false);
    };
    if !ready {
        window.destroy().map_err(|e| e.to_string())?;
    } else if !crate::placement::background_launch() {
        if let Err(error) = window.show().and_then(|()| window.set_focus()) {
            window.destroy().map_err(|e| e.to_string())?;
            return Err(error.to_string());
        }
    }
    if let Err(error) = receipt {
        return Err(error.to_string());
    }
    Ok(ready)
}

#[tauri::command]
pub fn detached_target(
    binding: String,
    webview: Webview,
    state: tauri::State<'_, DelightState>,
) -> Result<Option<Target>> {
    Ok(state
        .detached
        .lock()
        .map_err(|e| e.to_string())?
        .get(webview.label())
        .filter(|d| d.binding.matches(&binding))
        .map(|d| d.target.clone()))
}

#[tauri::command]
pub fn detached_bound(
    binding: String,
    webview: Webview,
    state: tauri::State<'_, DelightState>,
    success: bool,
) -> Result<bool> {
    let matched = state
        .detached
        .lock()
        .map_err(|e| e.to_string())?
        .get_mut(webview.label())
        .is_some_and(|d| d.binding.reply(&binding, success));
    Ok(matched && success)
}

#[tauri::command]
pub fn restore_tab(app: AppHandle, tab_id: String) -> Result<bool> {
    let Some(win) = app.get_window(&detached_label(&tab_id)) else {
        return Ok(false);
    };
    win.close().map_err(|e| e.to_string())?;
    Ok(true)
}

pub fn toggle_overlay_window(app: &AppHandle) -> Result<bool> {
    if let Some(win) = app.get_window("mini-overlay") {
        if win.is_visible().unwrap_or(false) {
            win.hide().map_err(|e| e.to_string())?;
            return Ok(false);
        }
        #[cfg(target_os = "macos")]
        if !crate::placement::background_launch() {
            let _ = app.show();
        }
        win.show().map_err(|e| e.to_string())?;
        if !crate::placement::background_launch() {
            win.set_focus().map_err(|e| e.to_string())?;
        }
        return Ok(true);
    }
    #[cfg(target_os = "macos")]
    if !crate::placement::background_launch() {
        let _ = app.show();
    }
    let win = canvas_window(app, "mini-overlay", "index.html?overlay=1", 640.0, 120.0)
        .title("Solir")
        .decorations(false)
        .always_on_top(true)
        .resizable(false)
        .build()
        .map_err(|e| e.to_string())?;
    if !crate::placement::background_launch() {
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(true)
}

#[tauri::command]
pub async fn toggle_mini_overlay(app: AppHandle) -> Result<bool> {
    toggle_overlay_window(&app)
}

#[tauri::command]
pub fn submit_overlay_prompt(app: AppHandle, webview: Webview, prompt: String) -> Result<()> {
    let text = prompt.trim();
    if webview.label() != "mini-overlay" || text.is_empty() {
        return Err("Invalid overlay submission".into());
    }
    host_event(&app, json!({"type":"overlayPromptSubmit","prompt":text}))?;
    webview.window().hide().map_err(|e| e.to_string())?;
    crate::focus_or_toggle_main_window(&app, false);
    Ok(())
}

#[tauri::command]
pub fn report_work(
    state: tauri::State<'_, DelightState>,
    active_runs: u32,
    active_ptys: u32,
) -> Result<()> {
    let mut w = state.work.lock().map_err(|e| e.to_string())?;
    w.runs = active_runs;
    w.ptys = active_ptys;
    Ok(())
}

#[tauri::command]
pub fn report_dirty(
    webview: Webview,
    state: tauri::State<'_, DelightState>,
    dirty: bool,
) -> Result<()> {
    let mut w = state.work.lock().map_err(|e| e.to_string())?;
    if dirty {
        w.dirty.insert(webview.label().into());
    } else {
        w.dirty.remove(webview.label());
    }
    Ok(())
}

#[tauri::command]
pub fn update_tray(
    app: AppHandle,
    active_runs: u32,
    pending_approvals: u32,
    recent_sessions: Option<Vec<crate::tray_menu::RawTraySession>>,
) -> Result<()> {
    crate::tray_menu::update_tray_snapshot(
        &app,
        active_runs,
        pending_approvals,
        recent_sessions.unwrap_or_default(),
    )
}

fn needs_confirmation(app: &AppHandle, label: &str, action: Action) -> bool {
    let state = app.state::<DelightState>();
    let Ok(mut work) = state.work.lock() else {
        return true;
    };
    if work.quitting {
        return false;
    }
    if work.pending.is_some() {
        return true;
    }
    let (unsaved, runs, ptys) = match action {
        Action::Quit => (!work.dirty.is_empty(), work.runs, work.ptys),
        _ => (work.dirty.contains(label), 0, 0),
    };
    if !unsaved && runs == 0 && ptys == 0 {
        return false;
    }
    work.seq += 1;
    let id = work.seq;
    work.pending = Some((id, label.into(), action));
    drop(work);
    if !crate::placement::background_launch() {
        if let Some(win) = app.get_window(label) {
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
    let payload =
        json!({"id":id,"action":action,"unsaved":unsaved,"activeRuns":runs,"activePtys":ptys});
    if let Err(err) = emit(app, label, "close-request", payload) {
        eprintln!("Cannot confirm close: {err}");
        if let Ok(mut work) = state.work.lock() {
            work.pending = None;
        }
    }
    true
}

#[tauri::command]
pub fn answer_close(
    app: AppHandle,
    webview: Webview,
    state: tauri::State<'_, DelightState>,
    id: u64,
    approved: bool,
) -> Result<()> {
    let mut work = state.work.lock().map_err(|e| e.to_string())?;
    let Some((seq, label, action)) = work.pending.as_ref() else {
        return Err("No close request".into());
    };
    if *seq != id || label != webview.label() {
        return Err("Unmatched close request".into());
    }
    let action = *action;
    work.pending = None;
    if !approved {
        return Ok(());
    }
    work.quitting = action == Action::Quit;
    drop(work);
    match action {
        Action::Quit => app.exit(0),
        Action::Close => {
            crate::browser::redock(&app, webview.label())?;
            webview.window().destroy().map_err(|e| e.to_string())?;
        }
        Action::Reload => webview.reload().map_err(|e| e.to_string())?,
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn can_update(app: &AppHandle) -> bool {
    let state = app.state::<DelightState>();
    let Ok(work) = state.work.lock() else {
        return false;
    };
    !work.quitting && work.pending.is_none() && work.ptys == 0 && work.dirty.is_empty()
}

pub fn guard_exit(app: &AppHandle) -> bool {
    needs_confirmation(app, "main", Action::Quit)
}

pub fn window_event(window: &tauri::Window, event: &WindowEvent) {
    let app = window.app_handle();
    let label = window.label();
    match event {
        WindowEvent::CloseRequested { api, .. } if label == "main" => {
            api.prevent_close();
            if !guard_exit(app) {
                app.exit(0);
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            if needs_confirmation(app, label, Action::Close)
                || crate::browser::redock(app, label).is_err()
            {
                api.prevent_close();
            }
        }
        WindowEvent::Destroyed => {
            app.state::<crate::AppDesktopState>()
                .sidecar
                .disconnect(label);
            app.state::<crate::media::MediaState>().stop(label);
            let state = app.state::<DelightState>();
            if let Ok(mut w) = state.work.lock() {
                w.dirty.remove(label);
            }
            let item = state
                .detached
                .lock()
                .ok()
                .and_then(|mut tabs| tabs.remove(label));
            if let Some(d) = item.filter(|d| d.target.kind != "conversation") {
                let _ = host_event(
                    app,
                    json!({"type":"detachedTabClosed","tabId":d.target.tab_id}),
                );
            }
        }
        _ => {}
    }
}

pub fn menu_action(app: &AppHandle, id: &str) {
    if id == "reload-view" {
        if crate::browser::reload_visible(app) {
            return;
        }
        if !needs_confirmation(app, "main", Action::Reload) {
            if let Some(view) = app.get_webview("main") {
                let _ = view.reload();
            }
        }
        return;
    }
    if let Some(action) = id.strip_prefix("solir-") {
        let _ = host_event(app, json!({"type":"menuAction","action":action}));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partition_browser_and_canvas_storage_by_home() {
        let home = std::path::Path::new("/home/first");
        let id = profile_for(home, "canvas");
        assert_eq!(id, profile_for(home, "canvas"));
        assert_ne!(id, profile_for(home, "browser"));
        assert_ne!(
            id,
            profile_for(std::path::Path::new("/home/other"), "canvas")
        );
    }

    #[test]
    fn remote_pages_cannot_be_canvas_hosts() {
        for url in [
            "https://tauri.localhost.example.com/",
            "http://127.0.0.1:8000",
            "https://example.com",
            "file:///etc/hosts",
        ] {
            assert!(!canvas_url(&url.parse().unwrap()));
        }
        assert!(!trusted("solir-browser-1"));
        assert!(trusted("main"));
        assert_ne!(detached_label("a/b"), detached_label("a:b"));
    }
}
