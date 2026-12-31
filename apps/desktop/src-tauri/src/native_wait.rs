use std::{
    io::{self, Read},
    process::Child,
    sync::mpsc::{self, Receiver, RecvTimeoutError},
    thread,
    time::{Duration, Instant},
};

pub(crate) enum Receipt {
    Startup,
    DetachedTab,
    #[cfg(target_os = "macos")]
    Capture,
}

impl Receipt {
    fn limit(self) -> Duration {
        match self {
            Self::Startup => Duration::from_secs(8),
            Self::DetachedTab => Duration::from_secs(30),
            #[cfg(target_os = "macos")]
            Self::Capture => Duration::from_secs(15),
        }
    }

    pub(crate) fn receive<T>(self, receiver: Receiver<T>) -> Result<T, RecvTimeoutError> {
        receiver.recv_timeout(self.limit())
    }
}

const DRIVER_START: Duration = Duration::from_secs(4);
const DRIVER_POLL: Duration = Duration::from_millis(30);
const SHUTDOWN_GRACE: Duration = Duration::from_secs(2);
const SHUTDOWN_POLL: Duration = Duration::from_millis(25);
const TRANSCRIPTION_LIMIT: Duration = Duration::from_secs(60);
const EXIT_POLL: Duration = Duration::from_millis(10);
const TRANSCRIPT_BYTES: usize = 256 * 1024;

fn observe<T>(
    deadline: Instant,
    period: Duration,
    mut check: impl FnMut() -> io::Result<Option<T>>,
) -> io::Result<T> {
    while Instant::now() < deadline {
        let observed = check()?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        if let Some(value) = observed {
            return Ok(value);
        }
        thread::park_timeout(period.min(remaining));
    }
    Err(io::ErrorKind::TimedOut.into())
}

pub(crate) fn retire(mut child: Child, socket: &str) {
    if observe(Instant::now() + SHUTDOWN_GRACE, SHUTDOWN_POLL, || {
        child.try_wait()
    })
    .is_err()
    {
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_file(socket);
    }
}

#[cfg(unix)]
fn socket_bound(path: &str) -> bool {
    use std::os::unix::fs::FileTypeExt;
    std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_socket())
}

#[cfg(not(unix))]
fn socket_bound(path: &str) -> bool {
    std::fs::symlink_metadata(path)
        .is_ok_and(|metadata| !metadata.is_dir() && !metadata.is_symlink())
}

pub(crate) fn driver_ready(child: &mut Child, path: &str) -> Result<(), String> {
    observe(Instant::now() + DRIVER_START, DRIVER_POLL, || {
        if let Some(status) = child.try_wait()? {
            return Err(io::Error::other(format!("cua-driver exited: {status}")));
        }
        Ok(socket_bound(path).then_some(()))
    })
    .map_err(|e| format!("cua-driver socket {path}: {e}"))
}

fn transcript(child: &mut Child) -> io::Result<Vec<u8>> {
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| io::Error::other("missing speech output"))?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout
            .take((TRANSCRIPT_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map(|_| bytes);
        let _ = tx.send(result);
    });
    let deadline = Instant::now() + TRANSCRIPTION_LIMIT;
    let data = rx
        .recv_timeout(TRANSCRIPTION_LIMIT)
        .map_err(io::Error::other)??;
    if data.len() > TRANSCRIPT_BYTES {
        return Err(io::Error::other("speech output exceeded size limit"));
    }
    let status = observe(deadline, EXIT_POLL, || child.try_wait())?;
    if !status.success() {
        return Err(io::Error::other("speech helper failed"));
    }
    Ok(data)
}

pub(crate) fn audio_output(mut child: Child) -> Result<Vec<u8>, String> {
    let result = transcript(&mut child);
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result.map_err(|_| "audio_transcription_failed".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_observed_results_can_finish() {
        assert_eq!(
            observe(Instant::now() + DRIVER_START, DRIVER_POLL, || Ok(Some(17))).unwrap(),
            17
        );
        assert_eq!(
            observe(Instant::now(), DRIVER_POLL, || Ok(Some(17)))
                .unwrap_err()
                .kind(),
            io::ErrorKind::TimedOut
        );
        let (tx, rx) = mpsc::channel::<bool>();
        drop(tx);
        assert_eq!(
            Receipt::DetachedTab.receive(rx),
            Err(RecvTimeoutError::Disconnected)
        );
    }

    #[test]
    #[cfg(unix)]
    fn ordinary_file_does_not_prove_driver_startup() {
        use std::os::unix::net::UnixListener;
        let p = std::env::temp_dir().join(format!("solir-check-{:x}.sock", rand::random::<u64>()));
        let path = p.to_str().unwrap();
        std::fs::write(path, []).unwrap();
        assert!(!socket_bound(path));
        std::fs::remove_file(path).unwrap();
        let _listener = UnixListener::bind(path).unwrap();
        assert!(socket_bound(path));
        std::fs::remove_file(path).unwrap();
    }
}

#[cfg(target_os = "macos")]
pub(crate) mod desktop {
    use super::*;
    use std::os::unix::net::UnixStream;

    pub(crate) const STARTUP: Duration = Duration::from_secs(10);

    pub(crate) fn host_reply<T>(rx: &Receiver<T>, deadline: Instant) -> io::Result<T> {
        rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(io::Error::other)
    }

    pub(crate) fn host_connection(stream: &UnixStream, client: bool) -> io::Result<()> {
        let write_limit = if client {
            STARTUP
        } else {
            Duration::from_secs(2)
        };
        stream.set_write_timeout(Some(write_limit))
    }

    pub(crate) fn host_handshake(stream: &UnixStream, pending: bool) -> io::Result<()> {
        stream.set_read_timeout(pending.then_some(STARTUP))
    }

    pub(crate) fn poll_host() {
        thread::park_timeout(DRIVER_POLL);
    }

    pub(crate) fn next_drain_probe() {
        thread::park_timeout(Duration::from_secs(2));
    }

    pub(crate) async fn next_update_check() {
        tokio::time::sleep(Duration::from_secs(6 * 3600)).await;
    }

    pub(crate) fn update_client() -> reqwest::ClientBuilder {
        reqwest::Client::builder()
            .https_only(true)
            .connect_timeout(Duration::from_secs(12))
    }

    pub(crate) enum Download {
        Proof,
        Archive,
    }

    impl Download {
        pub(crate) fn request(
            self,
            client: &reqwest::Client,
            url: reqwest::Url,
        ) -> reqwest::RequestBuilder {
            let seconds = match self {
                Self::Proof => 30,
                Self::Archive => 600,
            };
            client.get(url).timeout(Duration::from_secs(seconds))
        }
    }
}
