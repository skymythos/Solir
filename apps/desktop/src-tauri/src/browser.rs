use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone)]
pub struct BrowserTabRecord {
    pub label: String,
    pub url: String,
    pub ephemeral: bool,
    pub bounds: BrowserBounds,
}

#[derive(Default)]
pub struct BrowserSlotState {
    tabs: Mutex<HashMap<String, BrowserTabRecord>>,
}

pub fn is_allowed_browser_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed == "about:blank" {
        return true;
    }
    let Ok(parsed) = tauri::Url::parse(trimmed) else {
        return false;
    };
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let lower = host.to_ascii_lowercase();
    if lower == "169.254.169.254" || lower == "metadata.google.internal" {
        return false;
    }
    true
}

fn webview_label_for_tab(tab_id: &str) -> String {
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
    format!("solir-browser-{clean}")
}

#[tauri::command]
pub fn browser_open_or_navigate(
    app: AppHandle,
    state: tauri::State<'_, BrowserSlotState>,
    tab_id: String,
    url: String,
    bounds: BrowserBounds,
    ephemeral: Option<bool>,
) -> Result<serde_json::Value, String> {
    if !is_allowed_browser_url(&url) {
        return Err(format!("blocked browser navigation url: {url}"));
    }
    let parsed_url = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    let label = webview_label_for_tab(&tab_id);
    if let Some(existing) = app.get_webview(&label) {
        existing.navigate(parsed_url).map_err(|e| e.to_string())?;
        let _ = existing.set_position(LogicalPosition::new(bounds.x, bounds.y));
        let _ = existing.set_size(LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)));
        if let Ok(mut guard) = state.tabs.lock() {
            if let Some(rec) = guard.get_mut(&tab_id) {
                rec.url = url.clone();
                rec.bounds = bounds;
            }
        }
        return Ok(serde_json::json!({ "ok": true, "tabId": tab_id, "label": label, "url": url }));
    }
    let main_window = app
        .get_window("main")
        .ok_or_else(|| "main window unavailable".to_string())?;
    let use_incognito = ephemeral.unwrap_or(false);
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(parsed_url))
        .incognito(use_incognito)
        .on_navigation(|target| is_allowed_browser_url(target.as_str()));
    let child = main_window
        .add_child(
            builder,
            LogicalPosition::new(bounds.x, bounds.y),
            LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)),
        )
        .map_err(|e| e.to_string())?;
    let _ = child.show();
    if let Ok(mut guard) = state.tabs.lock() {
        guard.insert(
            tab_id.clone(),
            BrowserTabRecord {
                label: label.clone(),
                url: url.clone(),
                ephemeral: use_incognito,
                bounds,
            },
        );
    }
    Ok(serde_json::json!({ "ok": true, "tabId": tab_id, "label": label, "url": url }))
}

#[tauri::command]
pub fn browser_set_bounds(
    app: AppHandle,
    state: tauri::State<'_, BrowserSlotState>,
    tab_id: String,
    bounds: BrowserBounds,
) -> Result<bool, String> {
    let label = webview_label_for_tab(&tab_id);
    let Some(wv) = app.get_webview(&label) else {
        return Ok(false);
    };
    wv.set_position(LogicalPosition::new(bounds.x, bounds.y))
        .map_err(|e| e.to_string())?;
    wv.set_size(LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)))
        .map_err(|e| e.to_string())?;
    if let Ok(mut guard) = state.tabs.lock() {
        if let Some(rec) = guard.get_mut(&tab_id) {
            rec.bounds = bounds;
        }
    }
    Ok(true)
}

#[tauri::command]
pub fn browser_set_visible(app: AppHandle, tab_id: String, visible: bool) -> Result<bool, String> {
    let label = webview_label_for_tab(&tab_id);
    let Some(wv) = app.get_webview(&label) else {
        return Ok(false);
    };
    if visible {
        wv.show().map_err(|e| e.to_string())?;
    } else {
        wv.hide().map_err(|e| e.to_string())?;
    }
    Ok(true)
}

#[tauri::command]
pub fn browser_reload(app: AppHandle, tab_id: String) -> Result<bool, String> {
    let label = webview_label_for_tab(&tab_id);
    let Some(wv) = app.get_webview(&label) else {
        return Ok(false);
    };
    wv.eval("window.location.reload()").map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn browser_go_back(app: AppHandle, tab_id: String) -> Result<bool, String> {
    let label = webview_label_for_tab(&tab_id);
    let Some(wv) = app.get_webview(&label) else {
        return Ok(false);
    };
    wv.eval("window.history.back()").map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn browser_go_forward(app: AppHandle, tab_id: String) -> Result<bool, String> {
    let label = webview_label_for_tab(&tab_id);
    let Some(wv) = app.get_webview(&label) else {
        return Ok(false);
    };
    wv.eval("window.history.forward()").map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn browser_close_tab(
    app: AppHandle,
    state: tauri::State<'_, BrowserSlotState>,
    tab_id: String,
) -> Result<bool, String> {
    let label = webview_label_for_tab(&tab_id);
    if let Ok(mut guard) = state.tabs.lock() {
        guard.remove(&tab_id);
    }
    let Some(wv) = app.get_webview(&label) else {
        return Ok(false);
    };
    wv.close().map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn browser_start_annotation_picker(app: AppHandle, tab_id: String) -> Result<bool, String> {
    let label = webview_label_for_tab(&tab_id);
    let Some(wv) = app.get_webview(&label) else {
        return Ok(false);
    };
    wv.eval("document.documentElement.dataset.solirAnnotationPicker='active';")
        .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn browser_capture_snapshot(app: AppHandle, tab_id: String) -> Result<serde_json::Value, String> {
    let label = webview_label_for_tab(&tab_id);
    let Some(wv) = app.get_webview(&label) else {
        return Ok(serde_json::json!({ "ok": false }));
    };
    let current_url = wv.url().map(|u| u.to_string()).unwrap_or_default();
    Ok(serde_json::json!({ "ok": true, "tabId": tab_id, "url": current_url }))
}

#[tauri::command]
pub fn browser_open_devtools(app: AppHandle, tab_id: String) -> Result<bool, String> {
    let label = webview_label_for_tab(&tab_id);
    let Some(wv) = app.get_webview(&label) else {
        return Ok(false);
    };
    #[cfg(debug_assertions)]
    {
        wv.open_devtools();
        Ok(true)
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = wv;
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_url_guardrail_blocks_file_and_metadata_ips() {
        assert!(is_allowed_browser_url("https://example.com"));
        assert!(is_allowed_browser_url("http://127.0.0.1:5173/app"));
        assert!(is_allowed_browser_url("about:blank"));
        assert!(!is_allowed_browser_url("file:///etc/passwd"));
        assert!(!is_allowed_browser_url("http://169.254.169.254/latest/meta-data"));
        assert!(!is_allowed_browser_url("http://metadata.google.internal/computeMetadata/v1/"));
    }
}
