use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::{approval, bridge::KeychainVault};
use ed25519_dalek::{Signer, SigningKey};
use rand::rngs::OsRng;
use serde::{Deserialize, Serialize};

struct Stream {
    tag: String,
    approvals: Arc<approval::Pending>,
    #[cfg(unix)]
    writer: std::os::unix::net::UnixStream,
}

#[cfg(unix)]
impl Drop for Stream {
    fn drop(&mut self) {
        let _ = self.writer.shutdown(std::net::Shutdown::Both);
    }
}

pub struct SolirdSidecar {
    pub socket_path: String,
    boot_secret: String,
    pub device_public_key_hex: String,
    signing_key: SigningKey,
    stdin_guard: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    streams: Mutex<HashMap<String, Stream>>,
}

pub(crate) fn resolve_solir_home() -> PathBuf {
    if let Some(dir) = std::env::var_os("SOLIR_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(".solir")
}

fn load_or_create_host_signing_key() -> Result<SigningKey, String> {
    let dir = resolve_solir_home().join("meta");
    let path = dir.join("host_device_key");
    let mut directory = std::fs::DirBuilder::new();
    directory.recursive(true);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        directory.mode(0o700);
        options.mode(0o600);
    }
    directory.create(dir).map_err(|e| e.to_string())?;
    match options.open(&path) {
        Ok(mut file) => {
            let key = SigningKey::generate(&mut OsRng);
            writeln!(file, "{}", hex::encode(key.to_bytes())).map_err(|e| e.to_string())?;
            Ok(key)
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            let meta = path.symlink_metadata().map_err(|e| e.to_string())?;
            if !meta.is_file() || meta.len() > 66 {
                return Err("Invalid host signing key file".into());
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if meta.permissions().mode() & 0o077 != 0 {
                    return Err("Host signing key must be private".into());
                }
            }
            let raw = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
            let mut bytes = [0u8; 32];
            hex::decode_to_slice(raw.trim(), &mut bytes).map_err(|_| "Invalid host signing key")?;
            Ok(SigningKey::from_bytes(&bytes))
        }
        Err(e) => Err(e.to_string()),
    }
}

fn socket_path() -> String {
    let name = format!("solir-{:016x}.sock", rand::random::<u64>());
    let preferred = resolve_solir_home().join("run").join(&name);
    if preferred.as_os_str().len() <= 96 {
        return preferred.to_string_lossy().into_owned();
    }
    std::env::temp_dir()
        .join(name)
        .to_string_lossy()
        .into_owned()
}

#[derive(Deserialize)]
struct Ready {
    ready: bool,
    socket: String,
}

#[derive(Deserialize)]
struct PersistSecrets {
    op: String,
    #[serde(default)]
    set: HashMap<String, String>,
    #[serde(default)]
    delete: Vec<String>,
}

fn persist_line(vault: &KeychainVault, line: &str) -> Result<(), String> {
    let message: PersistSecrets =
        serde_json::from_str(line).map_err(|_| "Invalid sidecar control message")?;
    if message.op != "secrets.persist" {
        return Ok(());
    }
    for (key, value) in message.set {
        if !key.trim().is_empty() && !value.is_empty() {
            vault.set_secret(key.trim(), &value)?;
        }
    }
    for key in message.delete {
        if !key.trim().is_empty() {
            vault.delete_secret(key.trim())?;
        }
    }
    Ok(())
}

fn monitor_stdout(stdout: ChildStdout, vault: Arc<KeychainVault>) -> mpsc::Receiver<Ready> {
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut lines = BufReader::new(stdout).lines();
        let Some(Ok(banner)) = lines.next() else {
            return;
        };
        let Ok(ready) = serde_json::from_str::<Ready>(&banner) else {
            return;
        };
        if sender.send(ready).is_err() {
            return;
        }
        for line in lines.map_while(Result::ok) {
            if persist_line(&vault, &line).is_err() {
                eprintln!("solird: credential persistence failed");
            }
        }
    });
    receiver
}

#[cfg(unix)]
fn notify_closed(view: &tauri::Webview) {
    if let Err(err) = view.eval("window.solirEmitLinkFrame?.(null)") {
        eprintln!("Failed to notify closed link: {err}");
    }
}

impl SolirdSidecar {
    pub fn start(vault: Arc<KeychainVault>) -> Result<Self, String> {
        let signing_key = load_or_create_host_signing_key()?;
        let device_public_key_hex = hex::encode(signing_key.verifying_key().to_bytes());
        let boot_secret = hex::encode(rand::random::<[u8; 32]>());
        let socket_path = socket_path();
        let bin = resolve_solird_binary()?;
        let secrets = vault.export_all_secrets();
        let mut child = Command::new(&bin)
            .args(["--socket", &socket_path, "--handshake-stdin"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .map_err(|e| format!("failed to spawn solird ({}): {e}", bin.display()))?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let sidecar = Self {
            socket_path,
            boot_secret,
            device_public_key_hex,
            signing_key,
            stdin_guard: Mutex::new(stdin),
            child: Mutex::new(Some(child)),
            streams: Mutex::default(),
        };
        let receiver = monitor_stdout(stdout.ok_or("solird stdout unavailable")?, vault);
        sidecar.send_control(serde_json::json!({
            "bootSecret": sidecar.boot_secret,
            "devicePubKey": sidecar.device_public_key_hex,
            "hostName": "TauriDesktop",
            "secrets": secrets,
        }))?;
        let ready = receiver
            .recv_timeout(Duration::from_secs(8))
            .map_err(|e| format!("solird startup: {e}"))?;
        if !ready.ready || ready.socket != sidecar.socket_path {
            return Err("Unexpected solird ready banner".into());
        }
        Ok(sidecar)
    }

    fn send_control(&self, message: serde_json::Value) -> Result<(), String> {
        let mut guard = self
            .stdin_guard
            .lock()
            .map_err(|_| "solird stdin lock poisoned")?;
        let stdin = guard.as_mut().ok_or("solird stdin pipe closed")?;
        writeln!(stdin, "{message}")
            .and_then(|_| stdin.flush())
            .map_err(|e| format!("write solird control message: {e}"))
    }

    pub fn system_wake(&self) -> Result<(), String> {
        self.send_control(serde_json::json!({"op":"system.wake"}))
    }

    pub fn sync_secrets(
        &self,
        set: &HashMap<String, String>,
        delete: &[String],
    ) -> Result<(), String> {
        self.send_control(serde_json::json!({"op":"secrets.sync","set":set,"delete":delete}))
    }

    pub fn sync_computer_use(
        &self,
        active: bool,
        socket_path: &str,
        binary_path: &str,
        host_bundle_id: &str,
    ) -> Result<(), String> {
        self.send_control(serde_json::json!({"op":"computer_use.sync","computerUse":{
            "active":active,"socketPath":socket_path,"binaryPath":binary_path,"hostBundleId":host_bundle_id,
        }}))
    }

    pub fn authorize(
        &self,
        label: &str,
        prompt: approval::Prompt,
        scope: approval::Scope,
    ) -> Result<serde_json::Value, String> {
        let streams = self.streams.lock().map_err(|_| "Clef stream unavailable")?;
        if label != "main"
            || !streams
                .values()
                .any(|stream| stream.approvals.consume(&prompt, scope).is_ok())
        {
            return Err("No matching pending approval".into());
        }
        let message = format!(
            "solir.clef.approval.v1|{}|{}|{}",
            prompt.challenge_hash,
            prompt.nonce,
            scope.name()
        );
        Ok(serde_json::json!({
            "grantScope":scope.name(),"publicKeyHex":self.device_public_key_hex,
            "signatureHex":hex::encode(self.signing_key.sign(message.as_bytes()).to_bytes()),
            "actor":"Tauri Host",
        }))
    }

    #[cfg(unix)]
    fn connect_stream<F>(
        &self,
        on_frame: F,
        on_close: impl FnOnce(&str) + Send + 'static,
    ) -> Result<Stream, String>
    where
        F: Fn(Vec<u8>) -> bool + Send + 'static,
    {
        use std::os::unix::net::UnixStream;
        let mut stream =
            UnixStream::connect(&self.socket_path).map_err(|e| format!("connect UDS: {e}"))?;
        let line = format!("{}\n", self.boot_secret);
        stream
            .write_all(line.as_bytes())
            .map_err(|e| format!("write bootSecret: {e}"))?;
        let mut reader = stream.try_clone().map_err(|e| format!("clone UDS: {e}"))?;
        let tag = hex::encode(rand::random::<[u8; 16]>());
        let connection = Stream {
            tag: tag.clone(),
            writer: stream,
            approvals: Arc::default(),
        };
        let approvals = connection.approvals.clone();
        thread::spawn(move || {
            let mut header = [0u8; 5];
            while reader.read_exact(&mut header).is_ok() {
                let len = u32::from_be_bytes([header[1], header[2], header[3], header[4]]) as usize;
                if len > 16 * 1024 * 1024 {
                    break;
                }
                let mut payload = vec![0u8; len];
                if len > 0 && reader.read_exact(&mut payload).is_err() {
                    break;
                }
                if header[0] == approval::RPC_REQUEST {
                    let Some(request) = approvals.route_request(&tag, &payload) else {
                        break;
                    };
                    if !on_frame(request) {
                        break;
                    }
                    continue;
                }
                approvals.observe_update(header[0], &payload);
                let mut full = Vec::with_capacity(5 + len);
                full.extend_from_slice(&header);
                full.extend_from_slice(&payload);
                if !on_frame(full) {
                    break;
                }
            }
            approvals.clear();
            on_close(&tag);
            let _ = reader.shutdown(std::net::Shutdown::Both);
        });
        Ok(connection)
    }

    #[cfg(unix)]
    pub fn send_frame(&self, webview: &tauri::Webview, bytes: &[u8]) -> Result<(), String> {
        use base64::Engine as _;
        use std::collections::hash_map::Entry;
        use tauri::Manager;
        let mut streams = self.streams.lock().map_err(|_| "Clef stream unavailable")?;
        if let Some((route, reply)) = approval::reply_route(webview.label(), bytes)? {
            let target = streams
                .values_mut()
                .find(|stream| stream.tag == route)
                .ok_or("Clef reverse route closed")?;
            return target
                .writer
                .write_all(&reply)
                .map_err(|e| format!("write Clef reply: {e}"));
        }
        let label = webview.label().to_string();
        let stream = match streams.entry(label.clone()) {
            Entry::Occupied(current) => current.into_mut(),
            Entry::Vacant(empty) => {
                let view = webview.clone();
                let main = webview.get_webview("main").ok_or("Main view unavailable")?;
                let owner = view.clone();
                empty.insert(self.connect_stream(
                    move |frame| {
                        let view = if frame[0] == approval::RPC_REQUEST {
                            &main
                        } else {
                            &view
                        };
                        let b64 = base64::engine::general_purpose::STANDARD.encode(frame);
                        view.eval(format!("window.solirEmitLinkFrame?.('{b64}')"))
                            .is_ok()
                    },
                    move |tag| {
                        let Some(host) = owner.try_state::<crate::AppDesktopState>() else {
                            return;
                        };
                        let Ok(mut open) = host.sidecar.streams.lock() else {
                            return;
                        };
                        if open
                            .get(owner.label())
                            .is_none_or(|stream| stream.tag != tag)
                        {
                            return;
                        }
                        open.remove(owner.label());
                        drop(open);
                        notify_closed(&owner);
                    },
                )?)
            }
        };
        if let Err(err) = stream.writer.write_all(bytes) {
            streams.remove(&label);
            drop(streams);
            notify_closed(webview);
            return Err(format!("write Clef frame: {err}"));
        }
        Ok(())
    }

    pub fn disconnect(&self, label: &str) {
        if let Ok(mut streams) = self.streams.lock() {
            streams.remove(label);
        }
    }

    #[cfg(not(unix))]
    pub fn send_frame(&self, _webview: &tauri::Webview, _bytes: &[u8]) -> Result<(), String> {
        Err("Unix domain sockets are unavailable".into())
    }

    pub fn stop(&self) {
        if let Ok(mut streams) = self.streams.lock() {
            streams.clear();
        }
        if let Ok(mut guard) = self.stdin_guard.lock() {
            guard.take();
        }
        let Ok(mut guard) = self.child.lock() else {
            return;
        };
        let Some(mut child) = guard.take() else {
            return;
        };
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            thread::sleep(Duration::from_millis(25));
        }
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_file(&self.socket_path);
    }
}

impl Drop for SolirdSidecar {
    fn drop(&mut self) {
        self.stop();
    }
}

fn wait_for_socket_ready(path: &str, timeout: Duration) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if std::path::Path::new(path).exists() {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(30));
    }
    Err(format!("timed out waiting for solird socket at {path}"))
}

fn resolve_solird_binary() -> Result<PathBuf, String> {
    if let Ok(env_bin) = std::env::var("SOLIRD_BIN") {
        let p = PathBuf::from(env_bin);
        if p.is_absolute() && p.is_file() {
            return Ok(p);
        }
        return Err("SOLIRD_BIN must point to a local executable by absolute path".into());
    }
    let bin_name = if cfg!(windows) {
        "solird.exe"
    } else {
        "solird"
    };
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(bin_name));
            candidates.push(dir.join("../Resources/bin").join(bin_name));
            candidates.push(dir.join("binaries").join(bin_name));
        }
    }
    #[cfg(debug_assertions)]
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../bin")
            .join(bin_name),
    );
    for cand in candidates {
        if cand.is_file() {
            return Ok(cand);
        }
    }
    Err("solird binary not found (run `make build` or set SOLIRD_BIN)".into())
}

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
    pub socket_path: String,
    pub binary_path: String,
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

    pub fn is_running(&mut self) -> bool {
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

        if let Err(err) = wait_for_socket_ready(&sock, Duration::from_secs(4)) {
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
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(bin_name));
            candidates.push(dir.join("../Resources/bin").join(bin_name));
            candidates.push(dir.join("binaries").join(bin_name));
        }
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn daemon_updates_preserve_unrelated_credentials_and_do_not_echo() {
        let vault = KeychainVault::new("test", true);
        vault.set_secret("existing", "kept").unwrap();
        persist_line(
            &vault,
            r#"{"op":"secrets.persist","set":{"new":"added","existing":""}}"#,
        )
        .unwrap();
        assert_eq!(vault.export_all_secrets()["new"], "added");
        persist_line(&vault, r#"{"op":"secrets.sync","delete":["existing"]}"#).unwrap();
        persist_line(&vault, r#"{"op":"secrets.persist","delete":["new"]}"#).unwrap();
        assert_eq!(
            vault.export_all_secrets(),
            HashMap::from([("existing".into(), "kept".into())])
        );
    }
}
