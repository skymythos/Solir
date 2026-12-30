use super::*;
use crate::native_wait::desktop::{self, STARTUP};
use crate::update;
mod identity;
use identity::verify_peer;
pub(super) use identity::{host_binary, prepare_host};
pub(crate) use identity::{local_hash, verify_bundle};
use std::path::Path;
use std::{
    collections::VecDeque,
    fs::{self, File, OpenOptions},
    io::{self, Error, ErrorKind},
    os::{
        fd::AsRawFd,
        unix::{
            fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt},
            net::{UnixListener, UnixStream},
        },
    },
    time::{Duration, Instant},
};

const ARG: &str = "--solir-runtime-host";
pub(super) const QUIT: &str = r#"{"op":"host.quit"}"#;
const GRACE: Duration = Duration::from_secs(30);
const MAX_FRAME: u64 = 4 * 1024 * 1024;

pub(crate) fn requested() -> bool {
    std::env::args_os().nth(1).is_some_and(|arg| arg == ARG)
}

#[derive(Deserialize)]
pub(super) struct Reply {
    pub(super) op: String,
    pub(super) id: u64,
    pub(super) ready: bool,
}

pub(super) struct Attachment {
    pub(super) stream: UnixStream,
    pub(super) boot: Bootstrap,
    pub(super) origin: String,
    pub(super) retiring: bool,
    pub(super) retired: Vec<String>,
    pub(super) vault: Arc<KeychainVault>,
    proofs: Vec<update::Proof>,
    replies: mpsc::Receiver<Reply>,
}

impl Attachment {
    pub(super) fn exchange(&mut self, mut value: serde_json::Value) -> io::Result<bool> {
        let id = rand::random::<u64>().max(1);
        value["id"] = id.into();
        writeln!(self.stream, "{value}")?;
        let deadline = Instant::now() + STARTUP;
        loop {
            let reply = desktop::host_reply(&self.replies, deadline)?;
            if reply.id == id && value["op"] == reply.op {
                return Ok(reply.ready);
            }
        }
    }
}

pub(crate) fn check_successor(
    sidecar: &SolirdSidecar,
    proof: &update::Proof,
    next: &str,
) -> io::Result<()> {
    let guard = sidecar
        .control
        .lock()
        .map_err(|_| Error::other("runtime unavailable"))?;
    let Some(Control::Attached(peer)) = guard.as_ref() else {
        return Err(Error::other("update requires an attached runtime"));
    };
    if peer.retiring {
        return Err(Error::other("runtime is retiring"));
    }
    verify_peer(&peer.stream, &host_binary(&peer.origin)?, &peer.origin)?;
    let mut chain = peer.proofs.clone();
    chain.push(proof.clone());
    if update::origin(&chain, next)? != peer.origin
        || serde_json::to_vec(&chain)?.len() > MAX_FRAME as usize / 2
    {
        return Err(Error::other("untrusted runtime update path"));
    }
    Ok(())
}

pub(crate) fn authorize_successor(
    sidecar: &SolirdSidecar,
    proof: update::Proof,
    hash: &str,
) -> io::Result<()> {
    let mut guard = sidecar
        .control
        .lock()
        .map_err(|_| Error::other("runtime unavailable"))?;
    let Some(Control::Attached(peer)) = guard.as_mut() else {
        return Err(Error::other("runtime disconnected"));
    };
    if !peer.exchange(serde_json::json!({"op":"host.upgrade","hash":hash,"proof":proof}))? {
        return Err(Error::other("host refused successor"));
    }
    Ok(())
}

pub(super) fn endpoint() -> io::Result<PathBuf> {
    let dir = resolve_solir_home().join("run");
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)?;
    let meta = dir.symlink_metadata()?;
    if !meta.is_dir() || meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o022 != 0 {
        return Err(ErrorKind::PermissionDenied.into());
    }
    Ok(dir.join("desktop.host"))
}

struct Listener {
    socket: UnixListener,
    path: PathBuf,
    _lock: File,
}

impl Listener {
    fn bind(path: PathBuf) -> io::Result<Self> {
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(path.with_extension("lock"))?;
        lock.try_lock().map_err(Error::other)?;
        if let Ok(meta) = path.symlink_metadata() {
            if !meta.file_type().is_socket() || meta.uid() != unsafe { libc::geteuid() } {
                return Err(ErrorKind::PermissionDenied.into());
            }
            fs::remove_file(&path)?;
        }
        let socket = UnixListener::bind(&path)?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
        socket.set_nonblocking(true)?;
        Ok(Self {
            socket,
            path,
            _lock: lock,
        })
    }

    fn accept(
        &self,
        limit: Duration,
        desktop: &Path,
        hash: &str,
    ) -> io::Result<Option<UnixStream>> {
        let deadline = Instant::now() + limit;
        while Instant::now() < deadline {
            match self.socket.accept() {
                Ok((stream, _)) => {
                    if let Err(error) = verify_peer(&stream, desktop, hash) {
                        eprintln!("solir native host: rejected peer: {error}");
                        continue;
                    }
                    stream.set_nonblocking(false)?;
                    desktop::host_connection(&stream, false)?;
                    return Ok(Some(stream));
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => desktop::poll_host(),
                Err(e) => return Err(e),
            }
        }
        Ok(None)
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_file(&self.path) {
            eprintln!("Native listener cleanup: {error}");
        }
    }
}

fn frame(input: &mut impl BufRead) -> io::Result<String> {
    let mut line = String::new();
    if input.take(MAX_FRAME).read_line(&mut line)? == 0 || !line.ends_with('\n') {
        return Err(ErrorKind::UnexpectedEof.into());
    }
    line.pop();
    Ok(line)
}

fn connect(path: &PathBuf, hash: &str, resume: bool) -> io::Result<UnixStream> {
    match UnixStream::connect(path) {
        Ok(stream) => return Ok(stream),
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused) => {}
        Err(e) => return Err(e),
    }
    if resume {
        return Err(Error::other("updated desktop lost its live runtime"));
    }
    let desktop = std::env::current_exe()?.canonicalize()?;
    let mut host = Command::new(prepare_host(&desktop, hash)?)
        .arg(ARG)
        .arg(desktop)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()?;
    let stdout = host.stdout.take().ok_or(ErrorKind::BrokenPipe)?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(frame(&mut BufReader::new(stdout)));
        let _ = host.wait();
    });
    if Receipt::Startup.receive(rx).map_err(Error::other)?? != "listening" {
        return Err(Error::other("native host unavailable"));
    }
    UnixStream::connect(path)
}

pub(super) fn attach(vault: Arc<KeychainVault>) -> io::Result<SolirdSidecar> {
    let signing_key = load_or_create_host_signing_key().map_err(Error::other)?;
    let device_public_key_hex = hex::encode(signing_key.verifying_key().to_bytes());
    let resume = std::env::args_os()
        .nth(1)
        .is_some_and(|v| v == update::REJOIN);
    let peer = open(vault, &device_public_key_hex, resume)?;
    Ok(SolirdSidecar {
        device_public_key_hex,
        signing_key,
        control: Mutex::new(Some(Control::Attached(peer))),
        streams: Mutex::default(),
    })
}

pub(super) fn open(
    vault: Arc<KeychainVault>,
    device: &str,
    resume: bool,
) -> io::Result<Box<Attachment>> {
    let hash = local_hash()?;
    let mut stream = connect(&endpoint()?, &hash, resume)?;
    desktop::host_handshake(&stream, true)?;
    desktop::host_connection(&stream, true)?;
    let mut input = BufReader::new(stream.try_clone()?);
    let greeting = frame(&mut input)?;
    let proofs: Vec<update::Proof> = match greeting.as_str() {
        "start" if !resume => Vec::new(),
        line => serde_json::from_str(
            line.strip_prefix("resume ")
                .ok_or(Error::other("unexpected native host state"))?,
        )?,
    };
    if resume && proofs.is_empty() {
        return Err(Error::other("missing update handoff"));
    }
    let origin = update::origin(&proofs, &hash)?;
    verify_peer(&stream, &host_binary(&origin)?, &origin)?;
    if greeting == "start" {
        writeln!(
            stream,
            "{}",
            serde_json::to_string(&vault.export_all_secrets())?
        )?;
    }
    let boot: Bootstrap = serde_json::from_str(&frame(&mut input)?)?;
    if boot.device != device {
        return Err(ErrorKind::PermissionDenied.into());
    }
    desktop::host_handshake(&stream, false)?;
    let (sender, replies) = mpsc::sync_channel(2);
    let writer = Arc::clone(&vault);
    thread::spawn(move || {
        while let Ok(line) = frame(&mut input) {
            if let Ok(reply) = serde_json::from_str::<Reply>(&line) {
                if sender.try_send(reply).is_err() {
                    eprintln!("Native control receipt unavailable");
                }
                continue;
            }
            if persist_line(&writer, &line).is_err() {
                eprintln!("solird: credential persistence failed");
            }
        }
    });
    let retired = proofs
        .iter()
        .map(update::Proof::source_hash)
        .collect::<io::Result<Vec<_>>>()?;
    Ok(Box::new(Attachment {
        stream,
        boot,
        origin,
        vault,
        proofs,
        replies,
        retiring: false,
        retired,
    }))
}

#[derive(Default)]
struct Persistence {
    client: Option<UnixStream>,
    pending: VecDeque<String>,
    bytes: usize,
}

impl Persistence {
    fn push(&mut self, line: String) -> Result<(), String> {
        if self.bytes + line.len() > MAX_FRAME as usize {
            return Err("credential backlog full".into());
        }
        self.bytes += line.len();
        self.pending.push_back(line);
        self.flush().map_err(|e| e.to_string())
    }

    fn flush(&mut self) -> io::Result<()> {
        let Some(stream) = self.client.as_mut() else {
            return Ok(());
        };
        while let Some(line) = self.pending.front() {
            writeln!(stream, "{line}")?;
            self.bytes -= line.len();
            self.pending.pop_front();
        }
        Ok(())
    }
}

fn await_control(listener: &Listener, input: &BufReader<UnixStream>) -> io::Result<()> {
    let mut descriptors =
        [input.get_ref().as_raw_fd(), listener.socket.as_raw_fd()].map(|fd| libc::pollfd {
            fd,
            events: libc::POLLIN,
            revents: 0,
        });
    while input.buffer().is_empty() {
        let result = unsafe { libc::poll(descriptors.as_mut_ptr(), 2, -1) };
        if result < 0 {
            let error = Error::last_os_error();
            if error.kind() == ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        if descriptors[0].revents != 0 {
            return Ok(());
        }
        if descriptors[1].revents != 0 {
            drop(listener.socket.accept()?);
        }
    }
    Ok(())
}

#[derive(Default)]
struct Lineage {
    hash: String,
    proofs: Vec<update::Proof>,
}

impl Lineage {
    fn advance(&mut self, command: &mut serde_json::Value) -> io::Result<()> {
        let proof = serde_json::from_value(command["proof"].take())?;
        let next = command["hash"].as_str().ok_or(ErrorKind::InvalidData)?;
        let mut path = self.proofs.clone();
        path.push(proof);
        if update::origin(&path, next)? != local_hash()?
            || update::origin(&path[path.len() - 1..], next)? != self.hash
        {
            return Err(Error::other("invalid update handoff"));
        }
        self.proofs = path;
        self.hash = next.to_owned();
        Ok(())
    }
}

fn control(
    listener: &Listener,
    daemon: &SolirdSidecar,
    input: &mut BufReader<UnixStream>,
    lineage: &mut Lineage,
    output: &Mutex<Persistence>,
) -> io::Result<bool> {
    loop {
        await_control(listener, input)?;
        let Ok(line) = frame(input) else { break };
        if line == QUIT {
            return Ok(true);
        }
        let mut command: serde_json::Value = serde_json::from_str(&line)?;
        if command["op"] == "host.upgrade" {
            let ready = lineage.advance(&mut command).is_ok();
            let ack = serde_json::json!({"op":"host.upgrade","id":command["id"],"ready":ready});
            output
                .lock()
                .map_err(|_| Error::other("native persistence unavailable"))?
                .push(ack.to_string())
                .map_err(Error::other)?;
            continue;
        }
        daemon.send_control(command).map_err(Error::other)?;
    }
    daemon
        .sync_computer_use(false, "", "", "")
        .map_err(Error::other)?;
    Ok(false)
}

pub(crate) fn serve() -> io::Result<()> {
    let desktop =
        PathBuf::from(std::env::args_os().nth(2).ok_or(ErrorKind::InvalidInput)?).canonicalize()?;
    let mut lineage = Lineage {
        hash: local_hash()?,
        proofs: Vec::new(),
    };
    let listener = Listener::bind(endpoint()?)?;
    println!("listening");
    let Some(mut stream) = listener.accept(STARTUP, &desktop, &lineage.hash)? else {
        return Ok(());
    };
    desktop::host_handshake(&stream, true)?;
    writeln!(stream, "start")?;
    let mut input = BufReader::new(stream.try_clone()?);
    let secrets = serde_json::from_str(&frame(&mut input)?)?;
    desktop::host_handshake(&stream, false)?;
    let output = Arc::new(Mutex::new(Persistence::default()));
    let writer = output.clone();
    let daemon = SolirdSidecar::start_direct(secrets, move |line| {
        writer
            .lock()
            .map_err(|_| "native persistence unavailable")?
            .push(line)
    })
    .map_err(Error::other)?;
    let boot = serde_json::to_string(&daemon.bootstrap().map_err(Error::other)?)?;
    loop {
        writeln!(stream, "{boot}")?;
        {
            let mut sink = output
                .lock()
                .map_err(|_| Error::other("native persistence unavailable"))?;
            sink.client = Some(stream);
            sink.flush()?;
        }
        if control(&listener, &daemon, &mut input, &mut lineage, &output)? {
            return Ok(());
        }
        output
            .lock()
            .map_err(|_| Error::other("native persistence unavailable"))?
            .client
            .take();
        let Some(next) = listener.accept(GRACE, &desktop, &lineage.hash)? else {
            return Ok(());
        };
        stream = next;
        writeln!(stream, "resume {}", serde_json::to_string(&lineage.proofs)?)?;
        input = BufReader::new(stream.try_clone()?);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn socket() -> PathBuf {
        std::env::temp_dir().join(format!("host-{:x}", rand::random::<u64>()))
    }

    #[test]
    fn both_endpoints_require_matching_native_identity() {
        let path = socket();
        let listener = Listener::bind(path.clone()).unwrap();
        assert!(Listener::bind(path.clone()).is_err());
        let client = UnixStream::connect(&path).unwrap();
        let (server, _) = listener.socket.accept().unwrap();
        let exe = std::env::current_exe().unwrap().canonicalize().unwrap();
        let hash = local_hash().unwrap();
        verify_peer(&server, &exe, &hash).unwrap();
        verify_peer(&client, &exe, &hash).unwrap();
        assert!(verify_peer(&server, &exe, &"00".repeat(20)).is_err());
        assert!(verify_peer(&server, &path, &hash).is_err());
        assert_eq!(path.metadata().unwrap().mode() & 0o777, 0o600);
        drop(listener);
        assert!(!path.exists());
        fs::remove_file(path.with_extension("lock")).unwrap();
    }

    #[test]
    fn incomplete_private_controls_are_not_committed() {
        assert!(frame(&mut QUIT.as_bytes()).is_err());
        let oversized = vec![b'a'; MAX_FRAME as usize + 1];
        assert!(frame(&mut oversized.as_slice()).is_err());
    }

    #[test]
    fn disconnected_credentials_wait_for_replacement() {
        let mut persistence = Persistence::default();
        persistence.push("first".into()).unwrap();
        persistence.push("second".into()).unwrap();
        let (writer, reader) = UnixStream::pair().unwrap();
        persistence.client = Some(writer);
        persistence.flush().unwrap();
        let mut input = BufReader::new(reader);
        assert_eq!(frame(&mut input).unwrap(), "first");
        assert_eq!(frame(&mut input).unwrap(), "second");
        assert_eq!(persistence.bytes, 0);
    }
}
