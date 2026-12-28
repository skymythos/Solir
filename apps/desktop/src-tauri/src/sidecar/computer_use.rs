use super::{bundled_binaries, socket_path};
use crate::native_wait;
use serde::Serialize;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerUseHostStatus {
    pub available: bool,
    pub running: bool,
    pub accessibility_granted: bool,
    pub screen_recording_granted: bool,
    pub requires_permissions: bool,
    pub attribution: String,
    pub binary_path: String,
    pub permission_mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Default)]
pub struct ComputerUseSidecar {
    child: Option<Child>,
    socket_path: String,
    binary_path: String,
    last_error: Option<String>,
}

#[cfg(target_os = "macos")]
fn mac_permissions() -> (bool, bool) {
    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
    }
    unsafe { (AXIsProcessTrusted(), CGPreflightScreenCaptureAccess()) }
}

impl ComputerUseSidecar {
    pub fn host_bundle_id() -> &'static str {
        "ai.solir.desktop"
    }

    pub fn sync_status(
        &mut self,
        sample: impl FnOnce(&mut Self) -> ComputerUseHostStatus,
        publish: impl FnOnce(bool, &str, &str) -> Result<(), String>,
    ) -> Result<ComputerUseHostStatus, String> {
        let mut status = sample(self);
        if status.running && (self.socket_path.is_empty() || self.binary_path.is_empty()) {
            status
                .error
                .get_or_insert_with(|| "Desktop Control endpoint missing".into());
        }
        let permitted = !status.requires_permissions
            || (status.accessibility_granted && status.screen_recording_granted);
        let active = permitted && status.available && status.running && status.error.is_none();
        if active {
            publish(true, &self.socket_path, &self.binary_path)?;
        } else {
            publish(false, "", "")?;
        }
        Ok(status)
    }

    fn is_running(&mut self) -> bool {
        if let Some(child) = self.child.as_mut() {
            match child.try_wait() {
                Ok(None) => return true,
                Ok(Some(_)) | Err(_) => {
                    self.child = None;
                    self.socket_path.clear();
                    self.binary_path.clear();
                }
            }
        }
        false
    }

    pub fn status(&mut self) -> ComputerUseHostStatus {
        let running = self.is_running();
        let resolved = resolve_cua_driver_binary();
        let available = resolved.is_some();
        let binary_path = resolved
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        let attribution = if available { "host" } else { "unavailable" };
        #[cfg(target_os = "macos")]
        let (accessibility_granted, screen_recording_granted) = mac_permissions();
        #[cfg(not(target_os = "macos"))]
        let (accessibility_granted, screen_recording_granted) = (true, true);
        ComputerUseHostStatus {
            available,
            running,
            accessibility_granted,
            screen_recording_granted,
            requires_permissions: cfg!(target_os = "macos"),
            attribution: attribution.to_string(),
            binary_path,
            permission_mode: "standard".to_string(),
            error: self.last_error.clone(),
        }
    }

    pub fn set_enabled(&mut self, enabled: bool) -> ComputerUseHostStatus {
        if !enabled {
            self.stop();
            return self.status();
        }
        if self.is_running() && !self.socket_path.is_empty() && !self.binary_path.is_empty() {
            return self.status();
        }
        let Some(bin) = resolve_cua_driver_binary() else {
            self.last_error = Some("cua-driver binary not found in bundle or PATH".into());
            return self.status();
        };
        let sock = socket_path();
        if let Some(dir) = std::path::Path::new(&sock).parent() {
            if let Err(err) = std::fs::create_dir_all(dir) {
                self.last_error = Some(err.to_string());
                return self.status();
            }
        }
        let child = Command::new(&bin)
            .args([
                "serve",
                "--embedded",
                "--permission-mode",
                "standard",
                "--host-bundle-id",
                Self::host_bundle_id(),
                "--socket",
                &sock,
            ])
            .env("CUA_DRIVER_EMBEDDED", "1")
            .env("CUA_DRIVER_HOST_BUNDLE_ID", Self::host_bundle_id())
            .env("CUA_DRIVER_PERMISSION_MODE", "standard")
            .env("CUA_DRIVER_DISABLE_SCREENCAPTURE", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();

        let mut spawned = match child {
            Ok(c) => c,
            Err(err) => {
                self.last_error = Some(format!("failed to launch cua-driver: {err}"));
                return self.status();
            }
        };

        if let Err(err) = native_wait::driver_ready(&mut spawned, &sock) {
            let _ = spawned.kill();
            let _ = spawned.wait();
            let _ = std::fs::remove_file(&sock);
            self.last_error = Some(err);
            return self.status();
        }

        self.child = Some(spawned);
        self.socket_path = sock;
        self.binary_path = bin.to_string_lossy().into_owned();
        self.last_error = None;
        self.status()
    }

    pub fn request_permissions(&mut self) -> ComputerUseHostStatus {
        #[cfg(target_os = "macos")]
        {
            let section = match mac_permissions() {
                (false, _) => "Accessibility",
                (true, false) => "ScreenCapture",
                (true, true) => return self.status(),
            };
            let url = format!(
                "x-apple.systempreferences:com.apple.preference.security?Privacy_{section}"
            );
            if let Err(e) = Command::new("/usr/bin/open").arg(url).status() {
                self.last_error = Some(e.to_string());
            }
        }
        self.status()
    }

    pub fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if !self.socket_path.is_empty() {
            let _ = std::fs::remove_file(&self.socket_path);
        }
        self.socket_path.clear();
        self.binary_path.clear();
        self.last_error = None;
    }
}

#[cfg(test)]
mod tests;

impl Drop for ComputerUseSidecar {
    fn drop(&mut self) {
        self.stop();
    }
}

fn resolve_cua_driver_binary() -> Option<PathBuf> {
    if let Ok(env_bin) = std::env::var("CUA_DRIVER_PATH") {
        let p = PathBuf::from(env_bin.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let bin_name = if cfg!(windows) {
        "cua-driver.exe"
    } else {
        "cua-driver"
    };
    let mut candidates = bundled_binaries(bin_name);
    if let Ok(home) = std::env::var("HOME") {
        candidates.push(
            PathBuf::from(home)
                .join(".local")
                .join("bin")
                .join(bin_name),
        );
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            candidates.push(dir.join(bin_name));
        }
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin").join(bin_name));
    candidates.push(PathBuf::from("/usr/local/bin").join(bin_name));
    candidates.into_iter().find(|c| c.is_file())
}
