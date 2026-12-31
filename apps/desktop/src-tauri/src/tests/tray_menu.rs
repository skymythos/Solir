use super::*;
use crate::bridge::{DesktopShellRuntime, DesktopTargetOS};
use crate::i18n_gen::{self, SolirTextKey};
use crate::i18n_store::NativeI18nSyncPacket;
use crate::DesktopI18nStore;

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
    let home = tempfile::tempdir().unwrap();
    let rt = DesktopShellRuntime::for_test(&home, DesktopTargetOS::MacOS, None);
    let mut store = DesktopI18nStore::hydrate(&rt, 1);

    let ready = build_tray_menu_entries(&store, &TraySnapshot::default());
    assert_eq!(ready[0].label, "Solir · Ready");
    assert!(!ready[0].enabled);
    assert!(ready
        .iter()
        .any(|item| item.label == "No Recent Conversations" && !item.enabled));
    assert!(ready
        .iter()
        .any(|item| item.item_id == ITEM_QUICK_PROMPT && item.label == "Quick Prompt…"));
    assert!(ready
        .iter()
        .any(|item| item.item_id == ITEM_NEW_CHAT && item.shortcut_key == "n"));
    assert!(ready
        .iter()
        .any(|item| item.item_id == ITEM_OPEN_SETTINGS && item.shortcut_key == ","));
    assert!(ready
        .iter()
        .any(|item| item.item_id == ITEM_QUIT && item.shortcut_key == "q"));

    let running_one = TraySnapshot::from_raw(1, 0, vec![]);
    assert_eq!(
        build_tray_menu_entries(&store, &running_one)[0].label,
        "▶ 1 Active Run"
    );
    assert_eq!(format_tray_badge(1, 0), "▶ 1");

    let running_many = TraySnapshot::from_raw(3, 0, vec![]);
    assert_eq!(
        build_tray_menu_entries(&store, &running_many)[0].label,
        "▶ 3 Active Runs"
    );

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
