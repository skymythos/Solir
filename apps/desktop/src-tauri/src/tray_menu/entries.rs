use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::i18n_gen::SolirTextKey;
use crate::i18n_store::DesktopI18nStore;

const RECENT_SESSION_LIMIT: usize = 5;
const SESSION_TITLE_LIMIT: usize = 48;
const PROJECT_NAME_LIMIT: usize = 20;

pub(crate) const ITEM_SHOW: &str = "show";
pub(crate) const ITEM_HIDE: &str = "hide";
pub(crate) const ITEM_QUIT: &str = "quit";
pub(crate) const ITEM_OPEN_APPROVALS: &str = "tray-open-approvals";
pub(crate) const ITEM_QUICK_PROMPT: &str = "tray-quick-prompt";
pub(crate) const ITEM_NEW_CHAT: &str = "tray-new-chat";
pub(crate) const ITEM_OPEN_SETTINGS: &str = "tray-open-settings";
pub(crate) const ITEM_SESSION_PREFIX: &str = "session:";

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
    item_entry(
        "tray-status",
        store.t(SolirTextKey::TrayStatusReady),
        false,
        false,
        "",
    )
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
