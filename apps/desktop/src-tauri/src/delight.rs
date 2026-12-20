use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[derive(Default)]
pub struct DelightState {
    active_work_count: AtomicUsize,
}

impl DelightState {
    pub fn set_active_work_count(&self, count: usize) {
        self.active_work_count.store(count, Ordering::Relaxed);
    }

    pub fn active_work_count(&self) -> usize {
        self.active_work_count.load(Ordering::Relaxed)
    }
}

fn detached_label(tab_id: &str) -> String {
    let clean: String = tab_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    format!("detached-{clean}")
}

#[tauri::command]
pub fn detach_tab(app: AppHandle, tab_id: String, title: Option<String>) -> Result<bool, String> {
    let label = detached_label(&tab_id);
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(true);
    }
    let url_path = format!("index.html?detachedTab={}", tab_id);
    let win_title = title.unwrap_or_else(|| "Solir".to_string());
    WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url_path.into()))
        .title(win_title)
        .inner_size(960.0, 680.0)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn restore_tab(app: AppHandle, tab_id: String) -> Result<bool, String> {
    let label = detached_label(&tab_id);
    if let Some(win) = app.get_webview_window(&label) {
        win.close().map_err(|e| e.to_string())?;
    }
    let _ = app.emit("solir://tab-restored", serde_json::json!({ "tabId": tab_id }));
    Ok(true)
}

#[tauri::command]
pub fn toggle_mini_overlay(app: AppHandle) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window("mini-overlay") {
        let visible = win.is_visible().unwrap_or(false);
        if visible {
            let _ = win.hide();
            return Ok(false);
        }
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(true);
    }
    WebviewWindowBuilder::new(&app, "mini-overlay", WebviewUrl::App("index.html?overlay=mini".into()))
        .title("Solir")
        .decorations(false)
        .always_on_top(true)
        .inner_size(640.0, 120.0)
        .resizable(false)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn submit_overlay_prompt(app: AppHandle, prompt: String) -> Result<bool, String> {
    let trimmed = prompt.trim().to_string();
    if trimmed.is_empty() {
        return Ok(false);
    }
    let _ = app.emit("solir://overlay-prompt", serde_json::json!({ "prompt": trimmed }));
    if let Some(overlay) = app.get_webview_window("mini-overlay") {
        let _ = overlay.hide();
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.set_focus();
    }
    Ok(true)
}

#[tauri::command]
pub fn set_active_work_count(state: tauri::State<'_, DelightState>, count: usize) -> usize {
    state.set_active_work_count(count);
    count
}

#[tauri::command]
pub fn capture_appshot(_mode: Option<String>) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({
        "ok": false,
        "error": "appshot capture requires interactive display session",
    }))
}

fn resolve_speech_helper() -> Option<PathBuf> {
    if let Ok(env_bin) = std::env::var("SOLIR_SPEECH_BIN") {
        let p = PathBuf::from(env_bin.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for candidate in [
                dir.join("solir-speech"),
                dir.join("../Helpers/solir-speech"),
            ] {
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

#[tauri::command]
pub fn dictation_status(locale: Option<String>) -> serde_json::Value {
    let Some(bin) = resolve_speech_helper() else {
        return serde_json::json!({
            "available": false,
            "onDeviceSupported": false,
            "error": "solir-speech helper unavailable",
        });
    };
    let loc = locale.unwrap_or_else(|| "en-US".to_string());
    let out = Command::new(bin).args(["status", "--locale", &loc]).output();
    match out {
        Ok(res) if res.status.success() => serde_json::from_slice(&res.stdout)
            .unwrap_or_else(|_| serde_json::json!({ "available": false })),
        _ => serde_json::json!({ "available": false, "onDeviceSupported": false }),
    }
}

#[tauri::command]
pub fn dictation_transcribe(wav_path: String, locale: Option<String>) -> Result<serde_json::Value, String> {
    let bin = resolve_speech_helper()
        .ok_or_else(|| "solir-speech helper unavailable".to_string())?;
    let loc = locale.unwrap_or_else(|| "en-US".to_string());
    let out = Command::new(bin)
        .args(["transcribe", "--file", &wav_path, "--locale", &loc])
        .output()
        .map_err(|e| format!("run solir-speech: {e}"))?;
    let parsed: serde_json::Value =
        serde_json::from_slice(&out.stdout).map_err(|e| format!("parse solir-speech json: {e}"))?;
    Ok(parsed)
}
