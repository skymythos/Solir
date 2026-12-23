use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::{AppHandle, Manager, Wry};

const COMMANDS: &[(&str, &str, Option<&str>)] = &[
    ("solir-new-thread", "New Thread", Some("CmdOrCtrl+N")),
    ("solir-new-tab", "New Tab", Some("CmdOrCtrl+T")),
    ("solir-new-terminal", "New Terminal", None),
    (
        "solir-full-view",
        "Toggle Full View",
        Some("CmdOrCtrl+Shift+F"),
    ),
    (
        "solir-reopen-closed-tab",
        "Reopen Closed Tab",
        Some("CmdOrCtrl+Shift+T"),
    ),
    (
        "solir-close-other-tabs",
        "Close Other Tabs",
        Some("CmdOrCtrl+Alt+W"),
    ),
    (
        "solir-command-palette",
        "Command Palette",
        Some("CmdOrCtrl+K"),
    ),
    (
        "solir-toggle-sidebar",
        "Toggle Sidebar",
        Some("CmdOrCtrl+B"),
    ),
    (
        "solir-toggle-inspector",
        "Toggle Inspector",
        Some("CmdOrCtrl+Alt+I"),
    ),
    (
        "solir-cycle-layout",
        "Cycle Layout",
        Some("CmdOrCtrl+Shift+B"),
    ),
    ("solir-open-review", "Open Changes", Some("Ctrl+Shift+G")),
    (
        "solir-toggle-changes",
        "Toggle Changes",
        Some("CmdOrCtrl+Alt+B"),
    ),
    (
        "solir-toggle-files",
        "Toggle Files",
        Some("CmdOrCtrl+Shift+E"),
    ),
    (
        "solir-toggle-terminal",
        "Toggle Terminal",
        Some("CmdOrCtrl+J"),
    ),
    ("solir-toggle-browser", "Toggle Browser", None),
    ("solir-open-settings", "Settings", Some("CmdOrCtrl+,")),
    ("reload-view", "Reload", Some("CmdOrCtrl+R")),
];

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    #[cfg(target_os = "macos")]
    route_close_items(app, &menu)?;
    let view = Submenu::new(app, "Workspace", true)?;
    for &(id, title, key) in COMMANDS {
        view.append(&MenuItem::with_id(app, id, title, true, key)?)?;
    }
    menu.append(&view)?;
    Ok(menu)
}

#[cfg(target_os = "macos")]
const CLOSE_ID: &str = "workspace-close-tab-or-window";

#[cfg(target_os = "macos")]
fn route_close_items(app: &AppHandle, menu: &Menu<Wry>) -> tauri::Result<()> {
    let title = tauri::menu::PredefinedMenuItem::close_window(app, None)?.text()?;
    let close = MenuItem::with_id(app, CLOSE_ID, &title, true, Some("CmdOrCtrl+W"))?;
    for item in menu.items()? {
        let Some(group) = item.as_submenu() else {
            continue;
        };
        for (index, child) in group.items()?.iter().enumerate() {
            let Some(standard) = child.as_predefined_menuitem() else {
                continue;
            };
            if standard.text()? == title {
                group.remove(standard)?;
                group.insert(&close, index)?;
            }
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn may_close_window(reply: &str, focused: bool) -> bool {
    focused && reply == "true"
}

#[cfg(target_os = "macos")]
fn close_tab_or_window(app: &AppHandle) -> tauri::Result<()> {
    let Some(window) = app.get_focused_window() else {
        return Ok(());
    };
    if window.label() != "main" {
        return window.close();
    }
    let Some(view) = app.get_webview("main") else {
        return Ok(());
    };
    view.eval_with_callback(
        "(()=>{const detail={closeWindow:false};window.dispatchEvent(new CustomEvent('solir:close-tab',{detail}));return detail.closeWindow===true})()",
        move |reply| {
            if may_close_window(&reply, window.is_focused().unwrap_or(false)) {
                if let Err(error) = window.close() {
                    eprintln!("Window close failed: {error}");
                }
            }
        },
    )
}

pub fn dispatch(app: &AppHandle, id: &str) {
    #[cfg(target_os = "macos")]
    if id == CLOSE_ID {
        if let Err(error) = close_tab_or_window(app) {
            eprintln!("Tab close request failed: {error}");
        }
        return;
    }
    if matches!(
        id,
        "solir-new-tab"
            | "solir-full-view"
            | "solir-reopen-closed-tab"
            | "solir-close-other-tabs"
            | "solir-open-review"
            | "solir-toggle-files"
            | "solir-toggle-changes"
    ) && !app
        .get_focused_window()
        .is_some_and(|window| window.label() == "main")
    {
        return;
    }
    crate::delight::menu_action(app, id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn shortcuts_have_one_owner_and_new_tab_does_not_launch_a_terminal() {
        let bindings: HashMap<_, _> = COMMANDS
            .iter()
            .filter_map(|(id, _, key)| key.map(|k| (k, *id)))
            .collect();
        assert_eq!(
            bindings.len(),
            COMMANDS.iter().filter(|v| v.2.is_some()).count()
        );
        assert_eq!(bindings["CmdOrCtrl+T"], "solir-new-tab");
        assert_eq!(bindings["CmdOrCtrl+Shift+E"], "solir-toggle-files");
        assert_eq!(bindings["Ctrl+Shift+G"], "solir-open-review");
        assert_eq!(bindings["CmdOrCtrl+Shift+F"], "solir-full-view");
        assert!(COMMANDS
            .iter()
            .any(|item| item.0 == "solir-new-terminal" && item.2.is_none()));
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn closing_a_window_requires_an_explicit_answer_and_current_focus() {
        for value in ["", "false", "null", "undefined", "1", "\"true\""] {
            assert!(!may_close_window(value, true));
        }
        assert!(!may_close_window("true", false));
        assert!(may_close_window("true", true));
    }
}
