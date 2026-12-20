//! Solir Shared Native Modules Core (Research Blueprint §5.3, §6.2, §6.3; INV-03, INV-08, INV-13)
//! Shared across:
//! - Desktop (macOS / Windows / Linux) via Tauri 2 static link
//! - Mobile (iOS Swift / Android Kotlin) via Mozilla UniFFI bindings
//!
//! Includes:
//! 1. Pure-Rust `redb` ACID L2 storage & binary handle cache (zero SQLite).
//! 2. Real Iroh 1.x QUIC P2P identity & zero-centralization relay policy (`INV-13`).
//! 3. Real Hybrid Post-Quantum E2EE: X25519 + NIST FIPS 203 ML-KEM-1024 + HKDF-SHA256 + AES-256-GCM.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use fips203::ml_kem_1024;
use fips203::traits::{Decaps, Encaps, KeyGen, SerDes};
use hkdf::Hkdf;
use iroh::{RelayMap, RelayMode, RelayUrl, SecretKey as IrohSecretKey};
use rand_core::{OsRng, RngCore};
use redb::{Database, ReadableDatabase, ReadableTable, TableDefinition};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use x25519_dalek::{PublicKey as X25519Public, StaticSecret as X25519Secret};

pub mod iroh_bridge;
pub mod wire_codec;

pub use iroh_bridge::{ClefFrame, IrohClefBridge, CLEF_FRAME_HEADER_BYTES, CLEF_IROH_ALPN};
pub use wire_codec::{
    compress_clef_frame, decompress_clef_frame, WireCompressionCodec, MAX_DECOMPRESSED_BYTES,
    MAX_EXPANSION_RATIO,
};

uniffi::setup_scaffolding!();

const KV_TABLE: TableDefinition<&str, &str> = TableDefinition::new("solir_kv");
const HANDLE_TABLE: TableDefinition<&str, &[u8]> = TableDefinition::new("solir_handles");
const ATTENTION_TABLE: TableDefinition<&str, u64> =
    TableDefinition::new("solir_attention_dismissals");

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error, Serialize, Deserialize, uniffi::Error)]
#[uniffi(flat_error)]
pub enum NativeModuleError {
    #[error("storage error: {message}")]
    Storage { message: String },
    #[error("crypto error: {message}")]
    Crypto { message: String },
    #[error("invalid relay url: {message}")]
    InvalidRelayUrl { message: String },
    #[error("wire limit exceeded: {message}")]
    WireLimitExceeded { message: String },
    #[error("lock poisoned")]
    LockPoisoned,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum RelayPolicy {
    DirectLanOnly,
    ByoRelay(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IrohP2PConfig {
    pub node_label: String,
    pub endpoint_id: String,
    pub relay_policy: RelayPolicy,
    pub enable_mdns: bool,
    pub pqc_kem: &'static str,
}

impl IrohP2PConfig {
    pub fn local_first(node_label: impl Into<String>, byo_relay: Option<String>) -> Self {
        let mut seed = [0u8; 32];
        OsRng.fill_bytes(&mut seed);
        let secret = IrohSecretKey::from_bytes(&seed);
        let endpoint_id = secret.public().to_string();
        let relay_policy = match byo_relay.filter(|s| !s.trim().is_empty()) {
            Some(url) => RelayPolicy::ByoRelay(url),
            None => RelayPolicy::DirectLanOnly,
        };
        Self {
            node_label: node_label.into(),
            endpoint_id,
            relay_policy,
            enable_mdns: true,
            pqc_kem: "X25519+ML-KEM-1024",
        }
    }

    /// Builds a real Iroh 1.x RelayMode that NEVER connects to an official centralized cloud relay (INV-13).
    pub fn to_iroh_relay_mode(&self) -> Result<RelayMode, NativeModuleError> {
        match &self.relay_policy {
            RelayPolicy::DirectLanOnly => Ok(RelayMode::Disabled),
            RelayPolicy::ByoRelay(raw_url) => {
                let parsed: RelayUrl = raw_url.parse().map_err(|e| {
                    NativeModuleError::InvalidRelayUrl {
                        message: format!("{e}"),
                    }
                })?;
                Ok(RelayMode::Custom(RelayMap::from(parsed)))
            }
        }
    }

    /// INV-13: Pairing and sync must never require an official centralized Solir server.
    pub fn is_zero_centralization_compliant(&self) -> bool {
        self.enable_mdns
    }
}

/// Real X25519 + NIST FIPS 203 ML-KEM-1024 Hybrid E2EE keypair.
pub struct PqcHybridKeypair {
    x25519_sk: X25519Secret,
    x25519_pk: X25519Public,
    ml_kem_ek: ml_kem_1024::EncapsKey,
    ml_kem_dk: ml_kem_1024::DecapsKey,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
#[serde(rename_all = "camelCase")]
pub struct PqcHybridPublicKey {
    pub x25519_pk: Vec<u8>,
    pub ml_kem_1024_ek: Vec<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
#[serde(rename_all = "camelCase")]
pub struct PqcEncryptedEnvelope {
    pub ephemeral_x25519_pk: Vec<u8>,
    pub ml_kem_1024_ct: Vec<u8>,
    pub nonce: Vec<u8>,
    pub ciphertext: Vec<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
#[serde(rename_all = "camelCase")]
pub struct SolirPairingTicket {
    pub node_label: String,
    pub iroh_endpoint_id: String,
    pub relay_mode: String,
    pub byo_relay_url: Option<String>,
    pub pqc_public_key: PqcHybridPublicKey,
}

impl PqcHybridKeypair {
    pub fn generate() -> Result<Self, NativeModuleError> {
        let x25519_sk = X25519Secret::random_from_rng(OsRng);
        let x25519_pk = X25519Public::from(&x25519_sk);
        let (ml_kem_ek, ml_kem_dk) = ml_kem_1024::KG::try_keygen().map_err(|_| {
            NativeModuleError::Crypto {
                message: "ml-kem-1024 keygen failed".into(),
            }
        })?;
        Ok(Self {
            x25519_sk,
            x25519_pk,
            ml_kem_ek,
            ml_kem_dk,
        })
    }

    pub fn public_key(&self) -> PqcHybridPublicKey {
        PqcHybridPublicKey {
            x25519_pk: self.x25519_pk.as_bytes().to_vec(),
            ml_kem_1024_ek: self.ml_kem_ek.clone().into_bytes().to_vec(),
        }
    }

    pub fn open(&self, envelope: &PqcEncryptedEnvelope, aad: &[u8]) -> Result<Vec<u8>, NativeModuleError> {
        let eph_arr: [u8; 32] = envelope
            .ephemeral_x25519_pk
            .as_slice()
            .try_into()
            .map_err(|_| NativeModuleError::Crypto {
                message: "invalid ephemeral x25519 public key length".into(),
            })?;
        let eph_pk = X25519Public::from(eph_arr);
        let x25519_ss = self.x25519_sk.diffie_hellman(&eph_pk);

        let ct_arr: [u8; ml_kem_1024::CT_LEN] = envelope
            .ml_kem_1024_ct
            .as_slice()
            .try_into()
            .map_err(|_| NativeModuleError::Crypto {
                message: "invalid ml-kem-1024 ciphertext length".into(),
            })?;
        let ct = ml_kem_1024::CipherText::try_from_bytes(ct_arr).map_err(|_| {
            NativeModuleError::Crypto {
                message: "invalid ml-kem-1024 ciphertext encoding".into(),
            }
        })?;
        let ml_ss = self
            .ml_kem_dk
            .try_decaps(&ct)
            .map_err(|_| NativeModuleError::Crypto {
                message: "ml-kem-1024 decapsulation failed".into(),
            })?;

        let key = derive_hybrid_aes256_key(x25519_ss.as_bytes(), &ml_ss.into_bytes())?;
        let nonce_arr: [u8; 12] = envelope
            .nonce
            .as_slice()
            .try_into()
            .map_err(|_| NativeModuleError::Crypto {
                message: "invalid aes-gcm nonce length".into(),
            })?;
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| NativeModuleError::Crypto {
            message: "aes-256-gcm key init failed".into(),
        })?;
        cipher
            .decrypt(
                Nonce::from_slice(&nonce_arr),
                Payload {
                    msg: &envelope.ciphertext,
                    aad,
                },
            )
            .map_err(|_| NativeModuleError::Crypto {
                message: "aes-256-gcm authentication failed".into(),
            })
    }
}

pub fn seal_hybrid_pqc(
    recipient: &PqcHybridPublicKey,
    plaintext: &[u8],
    aad: &[u8],
) -> Result<PqcEncryptedEnvelope, NativeModuleError> {
    let pk_arr: [u8; 32] = recipient
        .x25519_pk
        .as_slice()
        .try_into()
        .map_err(|_| NativeModuleError::Crypto {
            message: "invalid recipient x25519 key length".into(),
        })?;
    let recipient_x25519 = X25519Public::from(pk_arr);
    let eph_sk = X25519Secret::random_from_rng(OsRng);
    let eph_pk = X25519Public::from(&eph_sk);
    let x25519_ss = eph_sk.diffie_hellman(&recipient_x25519);

    let ek_arr: [u8; ml_kem_1024::EK_LEN] = recipient
        .ml_kem_1024_ek
        .as_slice()
        .try_into()
        .map_err(|_| NativeModuleError::Crypto {
            message: "invalid recipient ml-kem-1024 encaps key length".into(),
        })?;
    let ek = ml_kem_1024::EncapsKey::try_from_bytes(ek_arr).map_err(|_| {
        NativeModuleError::Crypto {
            message: "invalid ml-kem-1024 encaps key encoding".into(),
        }
    })?;
    let (ml_ss, ml_ct) = ek.try_encaps().map_err(|_| NativeModuleError::Crypto {
        message: "ml-kem-1024 encapsulation failed".into(),
    })?;

    let key = derive_hybrid_aes256_key(x25519_ss.as_bytes(), &ml_ss.into_bytes())?;
    let mut nonce = [0u8; 12];
    OsRng.fill_bytes(&mut nonce);

    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| NativeModuleError::Crypto {
        message: "aes-256-gcm key init failed".into(),
    })?;
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| NativeModuleError::Crypto {
            message: "aes-256-gcm encryption failed".into(),
        })?;

    Ok(PqcEncryptedEnvelope {
        ephemeral_x25519_pk: eph_pk.as_bytes().to_vec(),
        ml_kem_1024_ct: ml_ct.into_bytes().to_vec(),
        nonce: nonce.to_vec(),
        ciphertext,
    })
}

fn derive_hybrid_aes256_key(x25519_ss: &[u8], ml_kem_ss: &[u8]) -> Result<[u8; 32], NativeModuleError> {
    let mut ikm = Vec::with_capacity(x25519_ss.len() + ml_kem_ss.len());
    ikm.extend_from_slice(x25519_ss);
    ikm.extend_from_slice(ml_kem_ss);
    let hk = Hkdf::<Sha256>::new(Some(b"solir-hybrid-pqc-salt-v1"), &ikm);
    let mut okm = [0u8; 32];
    hk.expand(b"solir-x25519-mlkem1024-aes256gcm", &mut okm)
        .map_err(|_| NativeModuleError::Crypto {
            message: "hkdf expand failed".into(),
        })?;
    Ok(okm)
}

/// Pure-Rust `redb` ACID embedded store backing L2 KV and binary `solir://` handles (zero SQLite).
pub struct RedbL2Store {
    db: Database,
}

impl RedbL2Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, NativeModuleError> {
        if let Some(parent) = path.as_ref().parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| NativeModuleError::Storage {
                    message: e.to_string(),
                })?;
            }
        }
        let db = Database::create(path).map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        // Ensure tables exist immediately so reads never fail on fresh DB.
        let txn = db.begin_write().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        {
            let _ = txn.open_table(KV_TABLE).map_err(|e| NativeModuleError::Storage {
                message: e.to_string(),
            })?;
            let _ = txn
                .open_table(HANDLE_TABLE)
                .map_err(|e| NativeModuleError::Storage {
                    message: e.to_string(),
                })?;
            let _ = txn
                .open_table(ATTENTION_TABLE)
                .map_err(|e| NativeModuleError::Storage {
                    message: e.to_string(),
                })?;
        }
        txn.commit().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        Ok(Self { db })
    }

    pub fn set_string(&self, key: &str, value: &str) -> Result<(), NativeModuleError> {
        let txn = self.db.begin_write().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        {
            let mut table = txn.open_table(KV_TABLE).map_err(|e| NativeModuleError::Storage {
                message: e.to_string(),
            })?;
            table.insert(key, value).map_err(|e| NativeModuleError::Storage {
                message: e.to_string(),
            })?;
        }
        txn.commit().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })
    }

    pub fn get_string(&self, key: &str) -> Result<Option<String>, NativeModuleError> {
        let txn = self.db.begin_read().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        let table = txn.open_table(KV_TABLE).map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        let value = table
            .get(key)
            .map_err(|e| NativeModuleError::Storage {
                message: e.to_string(),
            })?
            .map(|guard| guard.value().to_string());
        Ok(value)
    }

    pub fn remove_string(&self, key: &str) -> Result<bool, NativeModuleError> {
        let txn = self.db.begin_write().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        let existed = {
            let mut table = txn.open_table(KV_TABLE).map_err(|e| NativeModuleError::Storage {
                message: e.to_string(),
            })?;
            let removed = table
                .remove(key)
                .map_err(|e| NativeModuleError::Storage {
                    message: e.to_string(),
                })?
                .is_some();
            removed
        };
        txn.commit().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        Ok(existed)
    }

    pub fn put_handle(&self, handle: &str, bytes: &[u8]) -> Result<(), NativeModuleError> {
        let txn = self.db.begin_write().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        {
            let mut table = txn
                .open_table(HANDLE_TABLE)
                .map_err(|e| NativeModuleError::Storage {
                    message: e.to_string(),
                })?;
            table
                .insert(handle, bytes)
                .map_err(|e| NativeModuleError::Storage {
                    message: e.to_string(),
                })?;
        }
        txn.commit().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })
    }

    pub fn get_handle(&self, handle: &str) -> Result<Option<Vec<u8>>, NativeModuleError> {
        let txn = self.db.begin_read().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        let table = txn
            .open_table(HANDLE_TABLE)
            .map_err(|e| NativeModuleError::Storage {
                message: e.to_string(),
            })?;
        let value = table
            .get(handle)
            .map_err(|e| NativeModuleError::Storage {
                message: e.to_string(),
            })?
            .map(|guard| guard.value().to_vec());
        Ok(value)
    }

    pub fn evict_handle(&self, handle: &str) -> Result<bool, NativeModuleError> {
        let txn = self.db.begin_write().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        let existed = {
            let mut table = txn
                .open_table(HANDLE_TABLE)
                .map_err(|e| NativeModuleError::Storage {
                    message: e.to_string(),
                })?;
            let removed = table
                .remove(handle)
                .map_err(|e| NativeModuleError::Storage {
                    message: e.to_string(),
                })?
                .is_some();
            removed
        };
        txn.commit().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        Ok(existed)
    }

    pub fn ack_session_attention(
        &self,
        session_id: &str,
        dismissed_at_unix_ms: u64,
    ) -> Result<bool, NativeModuleError> {
        let trimmed = session_id.trim();
        if trimmed.is_empty() {
            return Err(NativeModuleError::Storage {
                message: "session_id must not be empty".into(),
            });
        }
        let txn = self.db.begin_write().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        let advanced = {
            let mut table = txn
                .open_table(ATTENTION_TABLE)
                .map_err(|e| NativeModuleError::Storage {
                    message: e.to_string(),
                })?;
            let previous = table
                .get(trimmed)
                .map_err(|e| NativeModuleError::Storage {
                    message: e.to_string(),
                })?
                .map(|guard| guard.value());
            match previous {
                Some(current) if dismissed_at_unix_ms <= current => false,
                _ => {
                    table
                        .insert(trimmed, dismissed_at_unix_ms)
                        .map_err(|e| NativeModuleError::Storage {
                            message: e.to_string(),
                        })?;
                    true
                }
            }
        };
        if !advanced {
            return Ok(false);
        }
        txn.commit().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        Ok(true)
    }

    pub fn is_session_attention_dismissed(
        &self,
        session_id: &str,
        notification_unix_ms: u64,
    ) -> Result<bool, NativeModuleError> {
        let trimmed = session_id.trim();
        if trimmed.is_empty() {
            return Ok(false);
        }
        let txn = self.db.begin_read().map_err(|e| NativeModuleError::Storage {
            message: e.to_string(),
        })?;
        let table = txn
            .open_table(ATTENTION_TABLE)
            .map_err(|e| NativeModuleError::Storage {
                message: e.to_string(),
            })?;
        let dismissed_at = table
            .get(trimmed)
            .map_err(|e| NativeModuleError::Storage {
                message: e.to_string(),
            })?
            .map(|guard| guard.value());
        match dismissed_at {
            Some(ts) => Ok(ts >= notification_unix_ms),
            None => Ok(false),
        }
    }
}

/// Content-addressed in-memory handle cache (fast L1 fallback / test store).
#[derive(Default)]
pub struct HandleStore {
    entries: HashMap<String, Vec<u8>>,
}

impl HandleStore {
    pub fn put(&mut self, handle: impl Into<String>, bytes: Vec<u8>) {
        self.entries.insert(handle.into(), bytes);
    }

    pub fn get(&self, handle: &str) -> Option<&[u8]> {
        self.entries.get(handle).map(|v| v.as_slice())
    }

    pub fn evict(&mut self, handle: &str) -> bool {
        self.entries.remove(handle).is_some()
    }
}

/// Mozilla UniFFI exported unified Native Core for iOS (Swift), Android (Kotlin), and Desktop.
#[derive(uniffi::Object)]
pub struct SolirNativeCore {
    store: Mutex<RedbL2Store>,
    p2p: IrohP2PConfig,
    pqc_keys: PqcHybridKeypair,
}

#[uniffi::export]
impl SolirNativeCore {
    #[uniffi::constructor]
    pub fn open(
        db_path: String,
        node_label: String,
        byo_relay_url: Option<String>,
    ) -> Result<Arc<Self>, NativeModuleError> {
        let store = RedbL2Store::open(&db_path)?;
        let p2p = IrohP2PConfig::local_first(node_label, byo_relay_url);
        let _ = p2p.to_iroh_relay_mode()?;
        let pqc_keys = PqcHybridKeypair::generate()?;
        Ok(Arc::new(Self {
            store: Mutex::new(store),
            p2p,
            pqc_keys,
        }))
    }

    pub fn cache_put(&self, handle: String, bytes: Vec<u8>) -> Result<(), NativeModuleError> {
        self.store
            .lock()
            .map_err(|_| NativeModuleError::LockPoisoned)?
            .put_handle(&handle, &bytes)
    }

    pub fn cache_get(&self, handle: String) -> Result<Option<Vec<u8>>, NativeModuleError> {
        self.store
            .lock()
            .map_err(|_| NativeModuleError::LockPoisoned)?
            .get_handle(&handle)
    }

    pub fn cache_evict(&self, handle: String) -> Result<bool, NativeModuleError> {
        self.store
            .lock()
            .map_err(|_| NativeModuleError::LockPoisoned)?
            .evict_handle(&handle)
    }

    pub fn kv_set(&self, key: String, value: String) -> Result<(), NativeModuleError> {
        self.store
            .lock()
            .map_err(|_| NativeModuleError::LockPoisoned)?
            .set_string(&key, &value)
    }

    pub fn kv_get(&self, key: String) -> Result<Option<String>, NativeModuleError> {
        self.store
            .lock()
            .map_err(|_| NativeModuleError::LockPoisoned)?
            .get_string(&key)
    }

    pub fn kv_remove(&self, key: String) -> Result<bool, NativeModuleError> {
        self.store
            .lock()
            .map_err(|_| NativeModuleError::LockPoisoned)?
            .remove_string(&key)
    }

    pub fn ack_session_attention(
        &self,
        session_id: String,
        dismissed_at_unix_ms: u64,
    ) -> Result<bool, NativeModuleError> {
        self.store
            .lock()
            .map_err(|_| NativeModuleError::LockPoisoned)?
            .ack_session_attention(&session_id, dismissed_at_unix_ms)
    }

    pub fn is_session_attention_dismissed(
        &self,
        session_id: String,
        notification_unix_ms: u64,
    ) -> Result<bool, NativeModuleError> {
        self.store
            .lock()
            .map_err(|_| NativeModuleError::LockPoisoned)?
            .is_session_attention_dismissed(&session_id, notification_unix_ms)
    }

    pub fn pairing_ticket(&self) -> SolirPairingTicket {
        let (relay_mode, byo_relay_url) = match &self.p2p.relay_policy {
            RelayPolicy::DirectLanOnly => ("direct-lan-mdns".to_string(), None),
            RelayPolicy::ByoRelay(url) => ("iroh-p2p+byo-relay".to_string(), Some(url.clone())),
        };
        SolirPairingTicket {
            node_label: self.p2p.node_label.clone(),
            iroh_endpoint_id: self.p2p.endpoint_id.clone(),
            relay_mode,
            byo_relay_url,
            pqc_public_key: self.pqc_keys.public_key(),
        }
    }

    pub fn pqc_open(
        &self,
        envelope: PqcEncryptedEnvelope,
        aad: Vec<u8>,
    ) -> Result<Vec<u8>, NativeModuleError> {
        self.pqc_keys.open(&envelope, &aad)
    }
}

#[uniffi::export]
pub fn pqc_seal_for_peer(
    recipient: PqcHybridPublicKey,
    plaintext: Vec<u8>,
    aad: Vec<u8>,
) -> Result<PqcEncryptedEnvelope, NativeModuleError> {
    seal_hybrid_pqc(&recipient, &plaintext, &aad)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inv13_direct_lan_and_byo_relay_require_no_official_cloud() {
        let lan = IrohP2PConfig::local_first("macbook-pro", None);
        assert_eq!(lan.relay_policy, RelayPolicy::DirectLanOnly);
        assert!(lan.is_zero_centralization_compliant());
        assert!(matches!(lan.to_iroh_relay_mode(), Ok(RelayMode::Disabled)));
        assert!(!lan.endpoint_id.is_empty());

        let byo = IrohP2PConfig::local_first(
            "macbook-pro",
            Some("https://relay.example.internal".into()),
        );
        assert_eq!(
            byo.relay_policy,
            RelayPolicy::ByoRelay("https://relay.example.internal".into())
        );
        assert!(matches!(byo.to_iroh_relay_mode(), Ok(RelayMode::Custom(_))));
        assert!(byo.is_zero_centralization_compliant());
    }

    #[test]
    fn redb_l2_persists_handles_and_kv_across_reopen() {
        let db_path = std::env::temp_dir().join(format!(
            "solir-redb-test-{}.redb",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&db_path);

        {
            let core = SolirNativeCore::open(
                db_path.to_string_lossy().into_owned(),
                "solir-test-node".into(),
                None,
            )
            .expect("open redb core");
            core.kv_set("theme".into(), "vellum".into()).unwrap();
            core.cache_put("solir://attachments/s1/abc".into(), vec![9, 8, 7, 6])
                .unwrap();
        }

        {
            let reopened = SolirNativeCore::open(
                db_path.to_string_lossy().into_owned(),
                "solir-test-node".into(),
                None,
            )
            .expect("reopen redb core");
            assert_eq!(reopened.kv_get("theme".into()).unwrap(), Some("vellum".into()));
            assert_eq!(
                reopened
                    .cache_get("solir://attachments/s1/abc".into())
                    .unwrap(),
                Some(vec![9, 8, 7, 6])
            );
            assert!(reopened.cache_evict("solir://attachments/s1/abc".into()).unwrap());
            assert_eq!(
                reopened
                    .cache_get("solir://attachments/s1/abc".into())
                    .unwrap(),
                None
            );
        }

        let _ = std::fs::remove_file(&db_path);
    }

    #[test]
    fn real_x25519_and_ml_kem_1024_hybrid_e2ee_roundtrip_and_tamper_rejection() {
        let db_path = std::env::temp_dir().join(format!(
            "solir-pqc-e2ee-{}.redb",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&db_path);

        let receiver = SolirNativeCore::open(
            db_path.to_string_lossy().into_owned(),
            "macbook-receiver".into(),
            None,
        )
        .unwrap();
        let ticket = receiver.pairing_ticket();
        assert_eq!(ticket.pqc_public_key.x25519_pk.len(), 32);
        assert_eq!(ticket.pqc_public_key.ml_kem_1024_ek.len(), ml_kem_1024::EK_LEN);

        let plaintext = b"approve:deploy-prod:seq=42".to_vec();
        let aad = b"solir-session-1".to_vec();
        let env = pqc_seal_for_peer(ticket.pqc_public_key, plaintext.clone(), aad.clone()).unwrap();

        let opened = receiver.pqc_open(env.clone(), aad.clone()).unwrap();
        assert_eq!(opened, plaintext);

        // Tampered AAD must fail authentication
        assert!(receiver.pqc_open(env.clone(), b"wrong-session".to_vec()).is_err());

        // Tampered ciphertext must fail authentication
        let mut tampered = env;
        tampered.ciphertext[0] ^= 0x01;
        assert!(receiver.pqc_open(tampered, aad).is_err());

        let _ = std::fs::remove_file(&db_path);
    }

    #[test]
    fn handle_store_round_trip() {
        let mut store = HandleStore::default();
        store.put("solir://attachments/s1/abc", vec![1, 2, 3, 4]);
        assert_eq!(store.get("solir://attachments/s1/abc"), Some(&[1, 2, 3, 4][..]));
        assert!(store.evict("solir://attachments/s1/abc"));
        assert_eq!(store.get("solir://attachments/s1/abc"), None);
    }

    #[test]
    fn redb_monotonic_attention_dismissals_persist_across_reopen() {
        let db_path = std::env::temp_dir().join(format!(
            "solir-attention-dismissal-{}.redb",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&db_path);

        {
            let core = SolirNativeCore::open(
                db_path.to_string_lossy().into_owned(),
                "solir-mobile-companion".into(),
                None,
            )
            .expect("open redb core");
            assert!(!core
                .is_session_attention_dismissed("sess-alpha".into(), 1000)
                .unwrap());
            assert!(core
                .ack_session_attention("sess-alpha".into(), 2000)
                .unwrap());
            assert!(!core
                .ack_session_attention("sess-alpha".into(), 1500)
                .unwrap());
            assert!(!core
                .ack_session_attention("sess-alpha".into(), 2000)
                .unwrap());
            assert!(core
                .is_session_attention_dismissed("sess-alpha".into(), 1999)
                .unwrap());
            assert!(core
                .is_session_attention_dismissed("sess-alpha".into(), 2000)
                .unwrap());
            assert!(!core
                .is_session_attention_dismissed("sess-alpha".into(), 2001)
                .unwrap());
        }

        {
            let reopened = SolirNativeCore::open(
                db_path.to_string_lossy().into_owned(),
                "solir-mobile-companion".into(),
                None,
            )
            .expect("reopen redb core");
            assert!(reopened
                .is_session_attention_dismissed("sess-alpha".into(), 2000)
                .unwrap());
            assert!(!reopened
                .is_session_attention_dismissed("sess-alpha".into(), 2001)
                .unwrap());
            assert!(!reopened
                .ack_session_attention("sess-alpha".into(), 1800)
                .unwrap());
            assert!(reopened
                .ack_session_attention("sess-alpha".into(), 3000)
                .unwrap());
            assert!(reopened
                .is_session_attention_dismissed("sess-alpha".into(), 2500)
                .unwrap());
        }

        let _ = std::fs::remove_file(&db_path);
    }
}
