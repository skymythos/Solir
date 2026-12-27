use crate::NonEmptyPath;
use std::process::Command;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum HostAppId {
    Cursor,
    Vscode,
    Zed,
    Windsurf,
    Antigravity,
    Xcode,
    Ghostty,
    Iterm2,
    Warp,
    Terminal,
    Finder,
}

impl HostAppId {
    pub(super) fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "cursor" => Ok(Self::Cursor),
            "vscode" => Ok(Self::Vscode),
            "zed" => Ok(Self::Zed),
            "windsurf" => Ok(Self::Windsurf),
            "antigravity" => Ok(Self::Antigravity),
            "xcode" => Ok(Self::Xcode),
            "ghostty" => Ok(Self::Ghostty),
            "iterm2" => Ok(Self::Iterm2),
            "warp" => Ok(Self::Warp),
            "terminal" => Ok(Self::Terminal),
            "finder" => Ok(Self::Finder),
            _ => Err(format!("unsupported host application: {raw}")),
        }
    }

    #[cfg(target_os = "macos")]
    fn macos_app_name(self) -> Option<&'static str> {
        match self {
            Self::Cursor => Some("Cursor"),
            Self::Vscode => Some("Visual Studio Code"),
            Self::Zed => Some("Zed"),
            Self::Windsurf => Some("Windsurf"),
            Self::Antigravity => Some("Antigravity"),
            Self::Xcode => Some("Xcode"),
            Self::Ghostty => Some("Ghostty"),
            Self::Iterm2 => Some("iTerm"),
            Self::Warp => Some("Warp"),
            Self::Terminal => Some("Terminal"),
            Self::Finder => None,
        }
    }

    #[cfg(not(target_os = "macos"))]
    fn cli_bin(self) -> Option<&'static str> {
        match self {
            Self::Cursor => Some("cursor"),
            Self::Vscode => Some("code"),
            Self::Zed => Some("zed"),
            Self::Windsurf => Some("windsurf"),
            Self::Antigravity => Some("antigravity"),
            Self::Ghostty => Some("ghostty"),
            Self::Warp => Some("warp"),
            Self::Xcode | Self::Iterm2 | Self::Terminal | Self::Finder => None,
        }
    }
}

fn host_open_command(target_path: &NonEmptyPath, app: Option<HostAppId>) -> Command {
    let path_str = target_path.as_str();
    #[cfg(target_os = "macos")]
    let cmd = {
        let mut c = Command::new("/usr/bin/open");
        if let Some(app_name) = app.and_then(HostAppId::macos_app_name) {
            c.args(["-a", app_name]);
        } else if std::path::Path::new(path_str).is_dir() {
            c.args(["-a", "Finder"]);
        } else {
            c.arg("-R");
        }
        c.arg(path_str);
        c
    };
    #[cfg(target_os = "windows")]
    let cmd = {
        let mut c = match app.and_then(HostAppId::cli_bin) {
            Some(bin) => Command::new(bin),
            None => Command::new("explorer"),
        };
        if matches!(app, None | Some(HostAppId::Finder)) && !std::path::Path::new(path_str).is_dir()
        {
            c.arg("/select,");
        }
        c.arg(path_str);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let cmd = {
        let mut c = match app.and_then(HostAppId::cli_bin) {
            Some(bin) => Command::new(bin),
            None => Command::new("xdg-open"),
        };
        let path = std::path::Path::new(path_str);
        if app.and_then(HostAppId::cli_bin).is_none() && !path.is_dir() {
            c.arg(path.parent().unwrap_or(path));
        } else {
            c.arg(path);
        }
        c
    };
    cmd
}

pub(super) fn open_path_in_host(
    target_path: &NonEmptyPath,
    app: Option<HostAppId>,
) -> Result<(), String> {
    let mut cmd = host_open_command(target_path, app);
    let status = cmd
        .status()
        .map_err(|e| format!("file.openInHost failed: {e}"))?;
    if !status.success() {
        return Err(format!("file.openInHost failed: {status}"));
    }
    Ok(())
}

pub(super) async fn pick_directory_dialog(
    window: &tauri::Window,
    title: Option<String>,
) -> Option<String> {
    let mut picker = rfd::AsyncFileDialog::new()
        .set_parent(window)
        .set_can_create_directories(true);
    if let Some(title) = title {
        picker = picker.set_title(title);
    }
    let folder = picker.pick_folder().await?;
    folder.path().to_str().map(str::to_owned)
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn finder_reveals_files_and_editors_open_them() {
    let path = NonEmptyPath::parse("/workspace/path with spaces.sh").unwrap();
    for finder in [None, Some(HostAppId::Finder)] {
        let command = host_open_command(&path, finder);
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            ["-R", path.as_str()]
        );
    }
    let command = host_open_command(&path, Some(HostAppId::Vscode));
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        ["-a", "Visual Studio Code", path.as_str()]
    );
}
