use crate::native_wait::{self, Receipt};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;

const KEY_FILE_LIMIT: u64 = 66;
const SOCKET_PATH_LIMIT: usize = 96;
const PERSIST_SECRETS: &str = "secrets.persist";

use crate::{approval, bridge::KeychainVault};
use ed25519_dalek::{Signer, SigningKey};
use rand::rngs::OsRng;
use serde::Deserialize;

mod binaries;
use binaries::{bundled_binaries, resolve_solird_binary};
mod computer_use;
#[cfg(target_os = "macos")]
pub(crate) mod host;
#[cfg(target_os = "macos")]
pub(crate) mod rotation;
pub use computer_use::{ComputerUseHostStatus, ComputerUseSidecar};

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

#[derive(Clone, serde::Serialize, Deserialize)]
struct Bootstrap {
    socket: String,
    secret: String,
    device: String,
}

enum Control {
    Direct(ChildStdin, Child, Bootstrap),
    #[cfg(target_os = "macos")]
    Attached(Box<host::Attachment>),
}

impl Control {
    fn boot(&self) -> &Bootstrap {
        match self {
            Self::Direct(_, _, boot) => boot,
            #[cfg(target_os = "macos")]
            Self::Attached(peer) => &peer.boot,
        }
    }

    fn writer(&mut self) -> &mut dyn Write {
        match self {
            Self::Direct(pipe, _, _) => pipe,
            #[cfg(target_os = "macos")]
            Self::Attached(peer) => &mut peer.stream,
        }
    }
}

pub struct SolirdSidecar {
    pub device_public_key_hex: String,
    signing_key: SigningKey,
    control: Mutex<Option<Control>>,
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
            if !meta.is_file() || meta.len() > KEY_FILE_LIMIT {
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
    if preferred.as_os_str().len() <= SOCKET_PATH_LIMIT {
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
    if message.op != PERSIST_SECRETS {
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

fn monitor_stdout(
    stdout: ChildStdout,
    persist: impl Fn(String) -> Result<(), String> + Send + 'static,
) -> mpsc::Receiver<Ready> {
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
            if persist(line).is_err() {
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
        #[cfg(target_os = "macos")]
        return host::attach(vault).map_err(|e| format!("attach native host: {e}"));
        #[cfg(not(target_os = "macos"))]
        Self::start_direct(vault.export_all_secrets(), move |line| {
            persist_line(&vault, &line)
        })
    }

    fn start_direct(
        secrets: HashMap<String, String>,
        persist: impl Fn(String) -> Result<(), String> + Send + 'static,
    ) -> Result<Self, String> {
        let signing_key = load_or_create_host_signing_key()?;
        let device_public_key_hex = hex::encode(signing_key.verifying_key().to_bytes());
        let boot_secret = hex::encode(rand::random::<[u8; 32]>());
        let socket_path = socket_path();
        let bin = resolve_solird_binary()?;
        let mut child = Command::new(&bin)
            .args(["--socket", &socket_path, "--handshake-stdin"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .map_err(|e| format!("failed to spawn solird ({}): {e}", bin.display()))?;
        let stdin = child.stdin.take().ok_or("solird stdin unavailable")?;
        let stdout = child.stdout.take();
        let sidecar = Self {
            device_public_key_hex: device_public_key_hex.clone(),
            signing_key,
            control: Mutex::new(Some(Control::Direct(
                stdin,
                child,
                Bootstrap {
                    socket: socket_path.clone(),
                    secret: boot_secret.clone(),
                    device: device_public_key_hex,
                },
            ))),
            streams: Mutex::default(),
        };
        let receiver = monitor_stdout(stdout.ok_or("solird stdout unavailable")?, persist);
        sidecar.send_control(serde_json::json!({
            "bootSecret": boot_secret,
            "devicePubKey": sidecar.device_public_key_hex,
            "hostName": "TauriDesktop",
            "secrets": secrets,
        }))?;
        let ready = Receipt::Startup
            .receive(receiver)
            .map_err(|e| format!("solird startup: {e}"))?;
        if !ready.ready || ready.socket != socket_path {
            return Err("Unexpected solird ready banner".into());
        }
        Ok(sidecar)
    }

    fn bootstrap(&self) -> Result<Bootstrap, String> {
        let guard = self.control.lock().map_err(|_| "runtime unavailable")?;
        Ok(guard.as_ref().ok_or("runtime detached")?.boot().clone())
    }

    pub(crate) fn socket_path(&self) -> String {
        self.control
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|c| c.boot().socket.clone()))
            .unwrap_or_default()
    }

    fn send_control(&self, message: serde_json::Value) -> Result<(), String> {
        let mut guard = self
            .control
            .lock()
            .map_err(|_| "solird stdin lock poisoned")?;
        let stdin = guard.as_mut().ok_or("solird stdin pipe closed")?.writer();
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
        let boot = self.bootstrap()?;
        let mut stream =
            UnixStream::connect(&boot.socket).map_err(|e| format!("connect UDS: {e}"))?;
        let line = format!("{}\n", boot.secret);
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
                if len > approval::MAX_FRAME_BYTES {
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
        #[cfg(target_os = "macos")]
        if let Ok(mut guard) = self.control.lock() {
            if let Some(Control::Attached(peer)) = guard.as_mut() {
                if writeln!(peer.stream, "{}", host::QUIT).is_err() {
                    eprintln!("Native host already disconnected");
                }
            }
        }
        self.detach();
    }

    pub(crate) fn detach(&self) {
        if let Ok(mut streams) = self.streams.lock() {
            streams.clear();
        }
        let Ok(mut guard) = self.control.lock() else {
            return;
        };
        match guard.take() {
            Some(Control::Direct(pipe, child, boot)) => {
                drop(pipe);
                native_wait::retire(child, &boot.socket);
            }
            #[cfg(target_os = "macos")]
            Some(Control::Attached(peer)) => {
                let _ = peer.stream.shutdown(std::net::Shutdown::Both);
            }
            None => {}
        }
    }
}

impl Drop for SolirdSidecar {
    fn drop(&mut self) {
        self.detach();
    }
}

#[cfg(test)]
mod tests;
