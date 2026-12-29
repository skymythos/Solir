use std::collections::HashSet;
#[cfg(target_os = "macos")]
use std::ffi::{c_char, c_void, CStr, CString};
#[cfg(target_os = "macos")]
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager};

use crate::i18n_gen::SolirTextKey;
use crate::i18n_store::DesktopI18nStore;
use crate::AppDesktopState;

const TRAY_ID: &str = "solir-tray";
const RECENT_SESSION_LIMIT: usize = 5;
const SESSION_TITLE_LIMIT: usize = 48;
const PROJECT_NAME_LIMIT: usize = 20;

const ITEM_SHOW: &str = "show";
const ITEM_HIDE: &str = "hide";
const ITEM_QUIT: &str = "quit";
const ITEM_OPEN_APPROVALS: &str = "tray-open-approvals";
const ITEM_QUICK_PROMPT: &str = "tray-quick-prompt";
const ITEM_NEW_CHAT: &str = "tray-new-chat";
const ITEM_OPEN_SETTINGS: &str = "tray-open-settings";
const ITEM_SESSION_PREFIX: &str = "session:";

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

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RawTraySession {
    pub session_id: String,
    pub title: String,
    pub project_name: Option<String>,
    pub active: bool,
    pub running: bool,
    pub pending_approval: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TraySessionEntry {
    pub session_id: String,
    pub title: String,
    pub project_name: Option<String>,
    pub active: bool,
    pub running: bool,
    pub pending_approval: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TraySnapshot {
    pub active_runs: u32,
    pub pending_approvals: u32,
    pub recent_sessions: Vec<TraySessionEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayMenuEntry {
    pub separator: bool,
    pub item_id: String,
    pub label: String,
    pub enabled: bool,
    pub checked: bool,
    pub shortcut_key: String,
}

impl TraySnapshot {
    pub fn from_raw(
        active_runs: u32,
        pending_approvals: u32,
        raw_sessions: Vec<RawTraySession>,
    ) -> Self {
        let mut seen = HashSet::new();
        let mut recent_sessions = Vec::new();
        for raw in raw_sessions {
            if recent_sessions.len() >= RECENT_SESSION_LIMIT {
                break;
            }
            let Some(session_id) = normalize_session_id(&raw.session_id) else {
                continue;
            };
            if !seen.insert(session_id.clone()) {
                continue;
            }
            let title = truncate_chars(raw.title.trim(), SESSION_TITLE_LIMIT);
            let project_name = raw
                .project_name
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|value| truncate_chars(value, PROJECT_NAME_LIMIT));
            recent_sessions.push(TraySessionEntry {
                session_id,
                title,
                project_name,
                active: raw.active,
                running: raw.running,
                pending_approval: raw.pending_approval,
            });
        }
        Self {
            active_runs,
            pending_approvals,
            recent_sessions,
        }
    }
}

fn normalize_session_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > crate::thread_links::SESSION_ID_LIMIT
        || trimmed.contains("..")
        || trimmed.starts_with('.')
        || !trimmed
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn truncate_chars(value: &str, max_chars: usize) -> String {
    let count = value.chars().count();
    if count <= max_chars {
        return value.to_string();
    }
    let keep = max_chars.saturating_sub(1);
    let mut out: String = value.chars().take(keep).collect();
    out.push('…');
    out
}

fn format_count(
    store: &DesktopI18nStore,
    one: SolirTextKey,
    other: SolirTextKey,
    count: u32,
) -> String {
    let template = if count == 1 {
        store.t(one)
    } else {
        store.t(other)
    };
    template.replace("{{count}}", &count.to_string())
}

fn separator_entry() -> TrayMenuEntry {
    TrayMenuEntry {
        separator: true,
        item_id: String::new(),
        label: String::new(),
        enabled: false,
        checked: false,
        shortcut_key: String::new(),
    }
}

fn item_entry(
    item_id: impl Into<String>,
    label: impl Into<String>,
    enabled: bool,
    checked: bool,
    shortcut_key: &str,
) -> TrayMenuEntry {
    TrayMenuEntry {
        separator: false,
        item_id: item_id.into(),
        label: label.into(),
        enabled,
        checked,
        shortcut_key: shortcut_key.to_string(),
    }
}

fn build_status_entry(store: &DesktopI18nStore, snapshot: &TraySnapshot) -> TrayMenuEntry {
    if snapshot.pending_approvals > 0 {
        let text = format_count(
            store,
            SolirTextKey::TrayPendingApprovalsOne,
            SolirTextKey::TrayPendingApprovalsOther,
            snapshot.pending_approvals,
        );
        return item_entry(ITEM_OPEN_APPROVALS, format!("! {text}"), true, false, "");
    }
    if snapshot.active_runs > 0 {
        let text = format_count(
            store,
            SolirTextKey::TrayStatusRunningOne,
            SolirTextKey::TrayStatusRunningOther,
            snapshot.active_runs,
        );
        return item_entry("tray-status", format!("▶ {text}"), false, false, "");
    }
    item_entry("tray-status", store.t(SolirTextKey::TrayStatusReady), false, false, "")
}

fn format_session_label(store: &DesktopI18nStore, entry: &TraySessionEntry) -> String {
    let title = if entry.title.is_empty() {
        store.t(SolirTextKey::TrayUntitledSession)
    } else {
        entry.title.clone()
    };
    let mut label = if let Some(project) = entry.project_name.as_deref() {
        format!("{title} · {project}")
    } else {
        title.to_string()
    };
    if entry.pending_approval {
        label = format!("! {label}");
        return label;
    }
    if entry.running {
        label = format!("● {label}");
    }
    label
}

pub fn build_tray_menu_entries(
    store: &DesktopI18nStore,
    snapshot: &TraySnapshot,
) -> Vec<TrayMenuEntry> {
    let mut entries = vec![
        build_status_entry(store, snapshot),
        separator_entry(),
        item_entry(
            ITEM_QUICK_PROMPT,
            store.t(SolirTextKey::TrayQuickPrompt),
            true,
            false,
            "",
        ),
        item_entry(
            ITEM_NEW_CHAT,
            store.t(SolirTextKey::TrayNewChat),
            true,
            false,
            "n",
        ),
        separator_entry(),
        item_entry(
            "tray-recent-header",
            store.t(SolirTextKey::TrayRecentHeader),
            false,
            false,
            "",
        ),
    ];

    if snapshot.recent_sessions.is_empty() {
        entries.push(item_entry(
            "tray-recent-empty",
            store.t(SolirTextKey::TrayRecentEmpty),
            false,
            false,
            "",
        ));
    } else {
        for session in &snapshot.recent_sessions {
            entries.push(item_entry(
                format!("{ITEM_SESSION_PREFIX}{}", session.session_id),
                format_session_label(store, session),
                true,
                session.active,
                "",
            ));
        }
    }

    entries.push(separator_entry());
    entries.push(item_entry(
        ITEM_SHOW,
        store.t(SolirTextKey::TrayShow),
        true,
        false,
        "",
    ));
    entries.push(item_entry(
        ITEM_HIDE,
        store.t(SolirTextKey::TrayHide),
        true,
        false,
        "",
    ));
    entries.push(item_entry(
        ITEM_OPEN_SETTINGS,
        store.t(SolirTextKey::TraySettings),
        true,
        false,
        ",",
    ));
    entries.push(separator_entry());
    entries.push(item_entry(
        ITEM_QUIT,
        store.t(SolirTextKey::TrayQuit),
        true,
        false,
        "q",
    ));
    entries
}

pub fn format_tray_badge(active_runs: u32, pending_approvals: u32) -> String {
    if pending_approvals > 0 {
        return format!("! {pending_approvals}");
    }
    if active_runs == 0 {
        return String::new();
    }
    format!("▶ {active_runs}")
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

#[cfg(target_os = "macos")]
fn apply_menu_to_tray(
    app: &AppHandle,
    badge: String,
    entries: Vec<TrayMenuEntry>,
) -> Result<(), String> {
    let json = serde_json::to_string(&entries).map_err(|err| err.to_string())?;
    let json_cstr = CString::new(json).map_err(|err| err.to_string())?;
    let app_handle = app.clone();
    app.run_on_main_thread(move || {
        let Some(tray) = app_handle.tray_by_id(TRAY_ID) else {
            return;
        };
        if let Err(err) = tray.set_title(Some(&badge)) {
            eprintln!("Tray title update failed: {err}");
        }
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
    .map_err(|err| err.to_string())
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
    let app_handle = app.clone();
    app.run_on_main_thread(move || {
        let Some(tray) = app_handle.tray_by_id(TRAY_ID) else {
            return;
        };
        if let Err(err) = tray.set_title(Some(&badge)) {
            eprintln!("Tray title update failed: {err}");
        }
        match build_tauri_menu(&app_handle, &entries) {
            Ok(menu) => {
                if let Err(err) = tray.set_menu(Some(menu)) {
                    eprintln!("Tray menu update failed: {err}");
                }
            }
            Err(err) => eprintln!("Tray menu build failed: {err}"),
        }
    })
    .map_err(|err| err.to_string())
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
mod tests {
    use super::*;
    use crate::bridge::{DesktopShellRuntime, DesktopTargetOS};
    use crate::i18n_gen;
    use crate::i18n_store::NativeI18nSyncPacket;

    fn sample_raw(id: &str, title: &str) -> RawTraySession {
        RawTraySession {
            session_id: id.into(),
            title: title.into(),
            project_name: None,
            active: false,
            running: false,
            pending_approval: false,
        }
    }

    #[test]
    fn tray_snapshot_sanitizes_deduplicates_truncates_and_caps_sessions() {
        let long_title = "\u{6d4b}".repeat(60);
        let long_project = "\u{9879}".repeat(30);
        let raw = vec![
            sample_raw("", "empty"),
            sample_raw("../escape", "bad"),
            sample_raw(".hidden", "bad"),
            sample_raw("sess-1?run=1", "bad"),
            RawTraySession {
                session_id: "sess-1".into(),
                title: long_title,
                project_name: Some(long_project),
                active: true,
                running: true,
                pending_approval: false,
            },
            sample_raw("sess-1", "duplicate"),
            sample_raw("sess-2", "  "),
            sample_raw("sess-3", "Three"),
            sample_raw("sess-4", "Four"),
            sample_raw("sess-5", "Five"),
            sample_raw("sess-6", "Six"),
        ];

        let snapshot = TraySnapshot::from_raw(2, 1, raw);
        assert_eq!(snapshot.recent_sessions.len(), 5);
        assert_eq!(snapshot.recent_sessions[0].session_id, "sess-1");
        assert_eq!(snapshot.recent_sessions[0].title.chars().count(), 48);
        assert!(snapshot.recent_sessions[0].title.ends_with('…'));
        assert_eq!(
            snapshot.recent_sessions[0]
                .project_name
                .as_deref()
                .unwrap()
                .chars()
                .count(),
            20
        );
        assert_eq!(snapshot.recent_sessions[1].session_id, "sess-2");
        assert_eq!(snapshot.recent_sessions[1].title, "");
        assert_eq!(snapshot.recent_sessions[4].session_id, "sess-5");
    }

    #[test]
    fn tray_menu_entries_cover_status_states_badges_and_locale_switch() {
        let rt = DesktopShellRuntime::new(DesktopTargetOS::MacOS, None);
        let mut store = DesktopI18nStore::hydrate(&rt, 1);

        let ready = build_tray_menu_entries(&store, &TraySnapshot::default());
        assert_eq!(ready[0].label, "Solir · Ready");
        assert!(!ready[0].enabled);
        assert!(ready.iter().any(|item| item.label == "No Recent Conversations" && !item.enabled));
        assert!(ready.iter().any(|item| item.item_id == ITEM_QUICK_PROMPT && item.label == "Quick Prompt…"));
        assert!(ready.iter().any(|item| item.item_id == ITEM_NEW_CHAT && item.shortcut_key == "n"));
        assert!(ready.iter().any(|item| item.item_id == ITEM_OPEN_SETTINGS && item.shortcut_key == ","));
        assert!(ready.iter().any(|item| item.item_id == ITEM_QUIT && item.shortcut_key == "q"));

        let running_one = TraySnapshot::from_raw(1, 0, vec![]);
        assert_eq!(build_tray_menu_entries(&store, &running_one)[0].label, "▶ 1 Active Run");
        assert_eq!(format_tray_badge(1, 0), "▶ 1");

        let running_many = TraySnapshot::from_raw(3, 0, vec![]);
        assert_eq!(build_tray_menu_entries(&store, &running_many)[0].label, "▶ 3 Active Runs");

        let approval_one = TraySnapshot::from_raw(
            2,
            1,
            vec![
                RawTraySession {
                    session_id: "s-run".into(),
                    title: "Build".into(),
                    project_name: Some("Solir".into()),
                    active: true,
                    running: true,
                    pending_approval: false,
                },
                RawTraySession {
                    session_id: "s-wait".into(),
                    title: "".into(),
                    project_name: None,
                    active: false,
                    running: false,
                    pending_approval: true,
                },
            ],
        );
        let entries = build_tray_menu_entries(&store, &approval_one);
        assert_eq!(entries[0].item_id, ITEM_OPEN_APPROVALS);
        assert!(entries[0].enabled);
        assert_eq!(entries[0].label, "! Review 1 Pending Approval…");
        assert_eq!(format_tray_badge(2, 1), "! 1");
        assert!(entries.iter().any(|item| {
            item.item_id == "session:s-run" && item.checked && item.label == "● Build · Solir"
        }));
        assert!(entries.iter().any(|item| {
            item.item_id == "session:s-wait" && !item.checked && item.label == "! Untitled Conversation"
        }));

        let approval_two = TraySnapshot::from_raw(0, 2, vec![]);
        assert_eq!(
            build_tray_menu_entries(&store, &approval_two)[0].label,
            "! Review 2 Pending Approvals…"
        );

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
        let zh_entries = build_tray_menu_entries(&store, &approval_one);
        let untitled_zh = format!(
            "! {}",
            i18n_gen::ZH_CN_TABLE[SolirTextKey::TrayUntitledSession as usize]
        );
        assert!(zh_entries.iter().any(|item| item.label == untitled_zh));
        assert!(zh_entries.iter().any(|item| {
            item.item_id == ITEM_QUICK_PROMPT
                && item.label == i18n_gen::ZH_CN_TABLE[SolirTextKey::TrayQuickPrompt as usize]
        }));
        assert!(zh_entries.iter().any(|item| {
            item.item_id == ITEM_QUIT
                && item.label == i18n_gen::ZH_CN_TABLE[SolirTextKey::TrayQuit as usize]
        }));
    }
}
