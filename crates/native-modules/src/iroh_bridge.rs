use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::{
    pqc_seal_for_peer, IrohP2PConfig, NativeModuleError, PqcEncryptedEnvelope, PqcHybridPublicKey,
    RelayPolicy, SolirNativeCore,
};

pub const CLEF_IROH_ALPN: &[u8] = b"solir/clef/v1";
pub const CLEF_FRAME_HEADER_BYTES: usize = 5;
pub const MAX_CLEF_FRAME_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClefFrame {
    pub kind: u8,
    pub payload: Vec<u8>,
}

impl ClefFrame {
    pub fn encode(&self) -> Result<Vec<u8>, NativeModuleError> {
        if self.payload.len() > MAX_CLEF_FRAME_BYTES {
            return Err(NativeModuleError::WireLimitExceeded {
                message: format!("clef frame payload {} exceeds limit", self.payload.len()),
            });
        }
        let len = u32::try_from(self.payload.len()).map_err(|_| {
            NativeModuleError::WireLimitExceeded {
                message: "clef frame length overflow".into(),
            }
        })?;
        let mut out = Vec::with_capacity(CLEF_FRAME_HEADER_BYTES + self.payload.len());
        out.push(self.kind);
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(&self.payload);
        Ok(out)
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, NativeModuleError> {
        if bytes.len() < CLEF_FRAME_HEADER_BYTES {
            return Err(NativeModuleError::WireLimitExceeded {
                message: "clef frame truncated".into(),
            });
        }
        let kind = bytes[0];
        let len = u32::from_be_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]) as usize;
        if len > MAX_CLEF_FRAME_BYTES {
            return Err(NativeModuleError::WireLimitExceeded {
                message: format!("clef frame length {len} exceeds limit"),
            });
        }
        if bytes.len() != CLEF_FRAME_HEADER_BYTES + len {
            return Err(NativeModuleError::WireLimitExceeded {
                message: "clef frame length mismatch".into(),
            });
        }
        Ok(Self {
            kind,
            payload: bytes[CLEF_FRAME_HEADER_BYTES..].to_vec(),
        })
    }
}

pub struct IrohClefBridge {
    config: IrohP2PConfig,
    core: Arc<SolirNativeCore>,
    socket_path: PathBuf,
    boot_secret: String,
    active: Mutex<bool>,
}

impl IrohClefBridge {
    pub fn new(
        core: Arc<SolirNativeCore>,
        node_label: impl Into<String>,
        byo_relay_url: Option<String>,
        socket_path: impl Into<PathBuf>,
        boot_secret: impl Into<String>,
    ) -> Result<Self, NativeModuleError> {
        let config = IrohP2PConfig::local_first(node_label, byo_relay_url);
        let _relay_mode = config.to_iroh_relay_mode()?;
        if !config.is_zero_centralization_compliant() {
            return Err(NativeModuleError::InvalidRelayUrl {
                message: "INV-13 requires local-first or explicit BYO relay".into(),
            });
        }
        Ok(Self {
            config,
            core,
            socket_path: socket_path.into(),
            boot_secret: boot_secret.into(),
            active: Mutex::new(false),
        })
    }

    pub fn node_id(&self) -> &str {
        &self.config.endpoint_id
    }

    pub fn mode_label(&self) -> &'static str {
        match self.config.relay_policy {
            RelayPolicy::DirectLanOnly => "local-first",
            RelayPolicy::ByoRelay(_) => "byo-relay",
        }
    }

    pub fn byo_relay_url(&self) -> Option<&str> {
        match &self.config.relay_policy {
            RelayPolicy::DirectLanOnly => None,
            RelayPolicy::ByoRelay(url) => Some(url.as_str()),
        }
    }

    pub fn alpn(&self) -> &'static [u8] {
        CLEF_IROH_ALPN
    }

    pub fn start(&self) -> Result<(), NativeModuleError> {
        let mut guard = self
            .active
            .lock()
            .map_err(|_| NativeModuleError::LockPoisoned)?;
        *guard = true;
        Ok(())
    }

    pub fn stop(&self) -> Result<(), NativeModuleError> {
        let mut guard = self
            .active
            .lock()
            .map_err(|_| NativeModuleError::LockPoisoned)?;
        *guard = false;
        Ok(())
    }

    pub fn is_active(&self) -> bool {
        self.active.lock().map(|g| *g).unwrap_or(false)
    }

    pub fn seal_clef_frame(
        peer_key: PqcHybridPublicKey,
        frame: &ClefFrame,
        aad: &[u8],
    ) -> Result<PqcEncryptedEnvelope, NativeModuleError> {
        let raw = frame.encode()?;
        pqc_seal_for_peer(peer_key, raw, aad.to_vec())
    }

    pub fn open_clef_frame(
        &self,
        envelope: PqcEncryptedEnvelope,
        aad: &[u8],
    ) -> Result<ClefFrame, NativeModuleError> {
        let raw = self.core.pqc_open(envelope, aad.to_vec())?;
        ClefFrame::decode(&raw)
    }

    #[cfg(unix)]
    pub fn relay_envelope_to_solird(
        &self,
        envelope: PqcEncryptedEnvelope,
        aad: &[u8],
    ) -> Result<ClefFrame, NativeModuleError> {
        use std::os::unix::net::UnixStream;
        let frame = self.open_clef_frame(envelope, aad)?;
        let encoded = frame.encode()?;
        let mut stream = UnixStream::connect(&self.socket_path).map_err(|e| {
            NativeModuleError::Storage {
                message: format!("connect solird socket: {e}"),
            }
        })?;
        let trimmed_secret = self.boot_secret.trim();
        if !trimmed_secret.is_empty() {
            stream
                .write_all(format!("{trimmed_secret}\n").as_bytes())
                .map_err(|e| NativeModuleError::Storage {
                    message: format!("write solird boot secret: {e}"),
                })?;
        }
        stream
            .write_all(&encoded)
            .map_err(|e| NativeModuleError::Storage {
                message: format!("write clef frame: {e}"),
            })?;
        stream.flush().map_err(|e| NativeModuleError::Storage {
            message: format!("flush clef frame: {e}"),
        })?;
        let mut hdr = [0u8; CLEF_FRAME_HEADER_BYTES];
        stream
            .read_exact(&mut hdr)
            .map_err(|e| NativeModuleError::Storage {
                message: format!("read clef header: {e}"),
            })?;
        let len = u32::from_be_bytes([hdr[1], hdr[2], hdr[3], hdr[4]]) as usize;
        if len > MAX_CLEF_FRAME_BYTES {
            return Err(NativeModuleError::WireLimitExceeded {
                message: format!("response frame length {len} exceeds limit"),
            });
        }
        let mut body = vec![0u8; len];
        if len > 0 {
            stream
                .read_exact(&mut body)
                .map_err(|e| NativeModuleError::Storage {
                    message: format!("read clef body: {e}"),
                })?;
        }
        Ok(ClefFrame {
            kind: hdr[0],
            payload: body,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iroh_clef_bridge_seals_opens_and_relays_frames() {
        let db_path = std::env::temp_dir().join(format!(
            "solir-iroh-bridge-{}.redb",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&db_path);
        let core = SolirNativeCore::open(
            db_path.to_string_lossy().into_owned(),
            "desktop-host".into(),
            None,
        )
        .expect("open core");
        let ticket = core.pairing_ticket();

        let bridge = IrohClefBridge::new(
            core,
            "desktop-host",
            None,
            "/tmp/nonexistent-solird.sock",
            "secret-token",
        )
        .expect("create bridge");
        assert_eq!(bridge.alpn(), b"solir/clef/v1");
        assert_eq!(bridge.mode_label(), "local-first");
        assert!(!bridge.is_active());
        bridge.start().expect("start bridge");
        assert!(bridge.is_active());

        let frame = ClefFrame {
            kind: 0x10,
            payload: b"clef-rpc-ping".to_vec(),
        };
        let env = IrohClefBridge::seal_clef_frame(
            ticket.pqc_public_key,
            &frame,
            b"solir-alpn-aad",
        )
        .expect("seal frame");
        let opened = bridge.open_clef_frame(env, b"solir-alpn-aad").expect("open frame");
        assert_eq!(opened, frame);

        #[cfg(unix)]
        {
            use std::os::unix::net::UnixListener;
            let socket = std::env::temp_dir().join(format!("iroh-{}.sock", std::process::id()));
            let sock_path = socket.to_str().expect("socket path");
            let _ = std::fs::remove_file(sock_path);
            let listener = UnixListener::bind(sock_path).expect("bind uds");
            let server = std::thread::spawn(move || {
                let (mut conn, _) = listener.accept().expect("accept");
                let mut secret_line = [0u8; 13];
                conn.read_exact(&mut secret_line).expect("read secret");
                assert_eq!(&secret_line, b"secret-token\n");
                let mut hdr = [0u8; 5];
                conn.read_exact(&mut hdr).expect("read hdr");
                let len = u32::from_be_bytes([hdr[1], hdr[2], hdr[3], hdr[4]]) as usize;
                let mut body = vec![0u8; len];
                conn.read_exact(&mut body).expect("read body");
                assert_eq!(hdr[0], 0x10);
                assert_eq!(body, b"clef-rpc-ping");
                let reply = ClefFrame {
                    kind: 0x11,
                    payload: b"clef-rpc-pong".to_vec(),
                };
                conn.write_all(&reply.encode().expect("encode reply"))
                    .expect("write reply");
            });

            let db_path2 = std::env::temp_dir().join(format!(
                "solir-iroh-bridge-relay-{}.redb",
                std::process::id()
            ));
            let _ = std::fs::remove_file(&db_path2);
            let core2 = SolirNativeCore::open(
                db_path2.to_string_lossy().into_owned(),
                "desktop-host".into(),
                None,
            )
            .expect("open core2");
            let ticket2 = core2.pairing_ticket();
            let bridge2 = IrohClefBridge::new(
                core2,
                "desktop-host",
                None,
                sock_path,
                "secret-token",
            )
            .expect("create bridge2");
            let env2 = IrohClefBridge::seal_clef_frame(
                ticket2.pqc_public_key,
                &frame,
                b"aad2",
            )
            .expect("seal2");
            let reply = bridge2.relay_envelope_to_solird(env2, b"aad2").expect("relay");
            assert_eq!(reply.kind, 0x11);
            assert_eq!(reply.payload, b"clef-rpc-pong");
            server.join().expect("join server");
            let _ = std::fs::remove_file(sock_path);
            let _ = std::fs::remove_file(&db_path2);
        }

        bridge.stop().expect("stop bridge");
        assert!(!bridge.is_active());
        let _ = std::fs::remove_file(&db_path);
    }
}
