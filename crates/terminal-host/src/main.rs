use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use terminal_host::PtyHandoverChannel;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
#[cfg(unix)]
use std::os::unix::net::{UnixListener, UnixStream};

const MAX_SESSIONS: usize = 256;
const MAX_LINE_BYTES: usize = 1024 * 1024;
const B64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

struct TerminalHostState {
    channels: BTreeMap<String, PtyHandoverChannel>,
}

impl TerminalHostState {
    fn new() -> Self {
        Self {
            channels: BTreeMap::new(),
        }
    }

    fn handle_command(&mut self, raw_line: &str) -> (String, bool) {
        let line = raw_line.trim_end_matches(['\r', '\n']);
        if line.is_empty() {
            return ("ERR empty command".to_string(), false);
        }
        let mut parts = line.splitn(3, ' ');
        let op = parts.next().unwrap_or("");
        match op {
            "PING" => ("PONG".to_string(), false),
            "SHUTDOWN" => ("OK".to_string(), true),
            "LIST" => {
                let ids: Vec<&str> = self.channels.keys().map(String::as_str).collect();
                (format!("SESSIONS {}", ids.join(",")), false)
            }
            "DELETE" => {
                let session_id = parts.next().unwrap_or("").trim();
                if !is_valid_session_id(session_id) {
                    return ("ERR invalid session_id".to_string(), false);
                }
                self.channels.remove(session_id);
                ("OK".to_string(), false)
            }
            "READ" => {
                let session_id = parts.next().unwrap_or("").trim();
                if !is_valid_session_id(session_id) {
                    return ("ERR invalid session_id".to_string(), false);
                }
                let data = self
                    .channels
                    .get(session_id)
                    .map(PtyHandoverChannel::snapshot_bytes)
                    .unwrap_or_default();
                (format!("DATA {}", base64_encode(&data)), false)
            }
            "PUT" => {
                let session_id = parts.next().unwrap_or("").trim();
                let encoded = parts.next().unwrap_or("").trim();
                self.handle_put(session_id, encoded)
            }
            _ => (format!("ERR unknown command {op}"), false),
        }
    }

    fn handle_put(&mut self, session_id: &str, encoded: &str) -> (String, bool) {
        if !is_valid_session_id(session_id) {
            return ("ERR invalid session_id".to_string(), false);
        }
        let decoded = match base64_decode(encoded) {
            Ok(bytes) => bytes,
            Err(msg) => return (format!("ERR {msg}"), false),
        };
        if !self.channels.contains_key(session_id) {
            if self.channels.len() >= MAX_SESSIONS {
                return ("ERR max sessions reached".to_string(), false);
            }
            let mut channel = PtyHandoverChannel::new(session_id, 1);
            channel.prepare_handover();
            self.channels.insert(session_id.to_string(), channel);
        }
        if let Some(channel) = self.channels.get_mut(session_id) {
            channel.push_pty_output(decoded);
            return (format!("OK {}", channel.buffered_bytes()), false);
        }
        ("ERR session insert failed".to_string(), false)
    }
}

fn is_valid_session_id(id: &str) -> bool {
    if id.is_empty() || id.len() > 128 {
        return false;
    }
    if id.contains("..") {
        return false;
    }
    id.bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
}

fn base64_encode(input: &[u8]) -> String {
    if input.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut i = 0;
    while i < input.len() {
        let b0 = u32::from(input[i]);
        let b1 = if i + 1 < input.len() {
            u32::from(input[i + 1])
        } else {
            0
        };
        let b2 = if i + 2 < input.len() {
            u32::from(input[i + 2])
        } else {
            0
        };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(B64_TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if i + 1 < input.len() {
            out.push(B64_TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < input.len() {
            out.push(B64_TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

fn base64_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn base64_decode(input: &str) -> Result<Vec<u8>, &'static str> {
    if input.is_empty() {
        return Ok(Vec::new());
    }
    let bytes = input.as_bytes();
    if !bytes.len().is_multiple_of(4) {
        return Err("invalid base64 length");
    }
    let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
    for chunk in bytes.as_chunks::<4>().0 {
        let v0 = base64_val(chunk[0]).ok_or("invalid base64 char")?;
        let v1 = base64_val(chunk[1]).ok_or("invalid base64 char")?;
        let pad2 = chunk[2] == b'=';
        let pad3 = chunk[3] == b'=';
        if pad2 && !pad3 {
            return Err("invalid base64 padding");
        }
        let v2 = if pad2 {
            0
        } else {
            base64_val(chunk[2]).ok_or("invalid base64 char")?
        };
        let v3 = if pad3 {
            0
        } else {
            base64_val(chunk[3]).ok_or("invalid base64 char")?
        };
        out.push((v0 << 2) | (v1 >> 4));
        if !pad2 {
            out.push((v1 << 4) | (v2 >> 2));
        }
        if !pad3 {
            out.push((v2 << 6) | v3);
        }
    }
    Ok(out)
}

fn parse_socket_arg(args: &[String]) -> Result<PathBuf, String> {
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--socket" {
            let next = args
                .get(i + 1)
                .ok_or_else(|| "missing value for --socket".to_string())?;
            if next.trim().is_empty() {
                return Err("--socket path cannot be empty".to_string());
            }
            return Ok(PathBuf::from(next));
        }
        if let Some(rest) = args[i].strip_prefix("--socket=") {
            if rest.trim().is_empty() {
                return Err("--socket path cannot be empty".to_string());
            }
            return Ok(PathBuf::from(rest));
        }
        i += 1;
    }
    Err("usage: solir-terminal-host --socket <path>".to_string())
}

#[cfg(unix)]
fn prepare_socket_listener(socket_path: &Path) -> io::Result<UnixListener> {
    if let Some(parent) = socket_path.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent)?;
            fs::set_permissions(parent, fs::Permissions::from_mode(0o700))?;
        }
    }
    if socket_path.exists() {
        if UnixStream::connect(socket_path).is_ok() {
            return Err(io::Error::new(
                io::ErrorKind::AddrInUse,
                "terminal host socket is already active",
            ));
        }
        fs::remove_file(socket_path)?;
    }
    let listener = UnixListener::bind(socket_path)?;
    fs::set_permissions(socket_path, fs::Permissions::from_mode(0o600))?;
    Ok(listener)
}

#[cfg(unix)]
fn handle_connection(
    stream: UnixStream,
    state: Arc<Mutex<TerminalHostState>>,
    shutdown: Arc<AtomicBool>,
    socket_path: PathBuf,
) {
    let Ok(mut writer) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(stream);
    let mut buf = Vec::with_capacity(1024);
    loop {
        buf.clear();
        let read_res = read_bounded_line(&mut reader, &mut buf, MAX_LINE_BYTES);
        let n = match read_res {
            Ok(0) => return,
            Ok(n) => n,
            Err(err) => {
                let _ = writeln!(writer, "ERR {err}");
                let _ = writer.flush();
                return;
            }
        };
        if n == 0 {
            return;
        }
        let Ok(line) = std::str::from_utf8(&buf) else {
            let _ = writeln!(writer, "ERR invalid utf8");
            let _ = writer.flush();
            continue;
        };
        let (reply, should_shutdown) = {
            let Ok(mut guard) = state.lock() else {
                return;
            };
            guard.handle_command(line)
        };
        if writeln!(writer, "{reply}").is_err() || writer.flush().is_err() {
            return;
        }
        if should_shutdown {
            shutdown.store(true, Ordering::SeqCst);
            let _ = UnixStream::connect(&socket_path);
            return;
        }
    }
}

#[cfg(unix)]
fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    out: &mut Vec<u8>,
    limit: usize,
) -> io::Result<usize> {
    let mut total = 0;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(total);
        }
        let newline_pos = available.iter().position(|b| *b == b'\n');
        let take = match newline_pos {
            Some(idx) => idx + 1,
            None => available.len(),
        };
        if total + take > limit {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "command exceeds max line length",
            ));
        }
        out.extend_from_slice(&available[..take]);
        reader.consume(take);
        total += take;
        if newline_pos.is_some() {
            return Ok(total);
        }
    }
}

#[cfg(unix)]
fn serve_unix_socket(socket_path: &Path) -> io::Result<()> {
    let listener = prepare_socket_listener(socket_path)?;
    let state = Arc::new(Mutex::new(TerminalHostState::new()));
    let shutdown = Arc::new(AtomicBool::new(false));
    let mut handles = Vec::new();

    for incoming in listener.incoming() {
        if shutdown.load(Ordering::SeqCst) {
            break;
        }
        match incoming {
            Ok(stream) => {
                if shutdown.load(Ordering::SeqCst) {
                    break;
                }
                let st = Arc::clone(&state);
                let flag = Arc::clone(&shutdown);
                let sock = socket_path.to_path_buf();
                handles.push(thread::spawn(move || {
                    handle_connection(stream, st, flag, sock);
                }));
            }
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }

    for handle in handles {
        let _ = handle.join();
    }
    let _ = fs::remove_file(socket_path);
    Ok(())
}

#[cfg(not(unix))]
fn serve_unix_socket(_socket_path: &Path) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "solir-terminal-host requires unix domain sockets",
    ))
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let socket_path = match parse_socket_arg(&args) {
        Ok(path) => path,
        Err(msg) => {
            eprintln!("{msg}");
            process::exit(2);
        }
    };
    if let Err(err) = serve_unix_socket(&socket_path) {
        eprintln!("solir-terminal-host failed: {err}");
        process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_roundtrip_and_rejection() {
        let samples: &[&[u8]] = &[
            b"",
            b"a",
            b"ab",
            b"abc",
            b"hello solir pty\r\n\x1b[32mok\x1b[0m",
            &[0, 1, 2, 253, 254, 255],
        ];
        for sample in samples {
            let encoded = base64_encode(sample);
            let decoded = base64_decode(&encoded).expect("decode valid base64");
            assert_eq!(decoded.as_slice(), *sample);
        }
        assert!(base64_decode("abc").is_err());
        assert!(base64_decode("ab=a").is_err());
        assert!(base64_decode("ab!a").is_err());
    }

    #[test]
    fn state_machine_put_read_list_delete_and_ring_buffer() {
        let mut st = TerminalHostState::new();
        assert_eq!(st.handle_command("PING"), ("PONG".to_string(), false));

        let c1 = base64_encode(b"line-1\n");
        let c2 = base64_encode(b"line-2\n");
        assert_eq!(
            st.handle_command(&format!("PUT sess-a {c1}")),
            ("OK 7".to_string(), false)
        );
        assert_eq!(
            st.handle_command(&format!("PUT sess-a {c2}")),
            ("OK 14".to_string(), false)
        );
        assert_eq!(
            st.handle_command("LIST"),
            ("SESSIONS sess-a".to_string(), false)
        );

        let (read_resp, shutdown) = st.handle_command("READ sess-a");
        assert!(!shutdown);
        let b64 = read_resp.strip_prefix("DATA ").expect("data prefix");
        assert_eq!(base64_decode(b64).expect("decode"), b"line-1\nline-2\n");

        assert_eq!(st.handle_command("DELETE sess-a"), ("OK".to_string(), false));
        assert_eq!(st.handle_command("LIST"), ("SESSIONS ".to_string(), false));
        assert_eq!(st.handle_command("SHUTDOWN"), ("OK".to_string(), true));
        assert!(st.handle_command("PUT ../bad AA==").0.starts_with("ERR "));
    }

    #[cfg(unix)]
    #[test]
    fn uds_server_preserves_scrollback_across_client_reconnect_with_0600_perms() {
        let dir = env::temp_dir().join(format!(
            "solir-term-host-test-{}",
            process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create test dir");
        let sock = dir.join("terminal-host.sock");
        let server_sock = sock.clone();

        let server = thread::spawn(move || serve_unix_socket(&server_sock));

        let mut stream = None;
        for _ in 0..100 {
            if let Ok(s) = UnixStream::connect(&sock) {
                stream = Some(s);
                break;
            }
            thread::sleep(std::time::Duration::from_millis(10));
        }
        let s1 = stream.expect("connect to terminal host uds");

        let meta = fs::metadata(&sock).expect("socket metadata");
        assert_eq!(meta.permissions().mode() & 0o777, 0o600);

        let send_cmd = |conn: &UnixStream, cmd: &str| -> String {
            let mut w = conn.try_clone().expect("clone writer");
            writeln!(w, "{cmd}").expect("write cmd");
            w.flush().expect("flush cmd");
            let mut r = BufReader::new(conn.try_clone().expect("clone reader"));
            let mut line = String::new();
            r.read_line(&mut line).expect("read reply");
            line.trim_end_matches(['\r', '\n']).to_string()
        };

        assert_eq!(send_cmd(&s1, "PING"), "PONG");
        assert_eq!(
            send_cmd(&s1, &format!("PUT pty-42 {}", base64_encode(b"preserved-scrollback\n"))),
            "OK 21"
        );
        drop(s1);

        let s2 = UnixStream::connect(&sock).expect("reconnect simulating solird restart");
        assert_eq!(send_cmd(&s2, "LIST"), "SESSIONS pty-42");
        let reply = send_cmd(&s2, "READ pty-42");
        let payload = reply.strip_prefix("DATA ").expect("data prefix");
        assert_eq!(
            base64_decode(payload).expect("decode replay"),
            b"preserved-scrollback\n"
        );
        assert_eq!(send_cmd(&s2, "SHUTDOWN"), "OK");
        drop(s2);

        server.join().expect("join server").expect("clean server exit");
        assert!(!sock.exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
