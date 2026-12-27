//! Solir Shared Native Modules Core (Research Blueprint §5.3, §6.2, §6.3; INV-03, INV-08, INV-13)
//! Shared across:
//! - Desktop (macOS / Windows / Linux) via Tauri 2 static link
//! - Mobile (iOS Swift / Android Kotlin) via Mozilla UniFFI bindings
//!
//! Includes:
//! 1. Pure-Rust `redb` ACID L2 storage & binary handle cache (zero SQLite).
//! 2. Real Iroh 1.x QUIC P2P identity & zero-centralization relay policy (`INV-13`).
//! 3. Real Hybrid Post-Quantum E2EE: X25519 + NIST FIPS 203 ML-KEM-1024 + HKDF-SHA256 + AES-256-GCM.

use std::sync::{Arc, Mutex};

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use fips203::ml_kem_1024;
use fips203::traits::{Decaps, Encaps, KeyGen, SerDes};
use hkdf::Hkdf;
use iroh::{RelayMap, RelayMode, RelayUrl, SecretKey as IrohSecretKey};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use x25519_dalek::{PublicKey as X25519Public, StaticSecret as X25519Secret};

pub mod iroh_bridge;
mod store;
pub mod wire_codec;

pub use store::{HandleStore, RedbL2Store};

pub use iroh_bridge::{ClefFrame, IrohClefBridge, CLEF_FRAME_HEADER_BYTES, CLEF_IROH_ALPN};
pub use wire_codec::{
    compress_clef_frame, decompress_clef_frame, WireCompressionCodec, MAX_DECOMPRESSED_BYTES,
    MAX_EXPANSION_RATIO,
};

uniffi::setup_scaffolding!();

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
                let parsed: RelayUrl =
                    raw_url
                        .parse()
                        .map_err(|e| NativeModuleError::InvalidRelayUrl {
                            message: format!("{e}"),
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
        let (ml_kem_ek, ml_kem_dk) =
            ml_kem_1024::KG::try_keygen().map_err(|_| NativeModuleError::Crypto {
                message: "ml-kem-1024 keygen failed".into(),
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

    pub fn open(
        &self,
        envelope: &PqcEncryptedEnvelope,
        aad: &[u8],
    ) -> Result<Vec<u8>, NativeModuleError> {
        let eph_arr: [u8; 32] =
            envelope
                .ephemeral_x25519_pk
                .as_slice()
                .try_into()
                .map_err(|_| NativeModuleError::Crypto {
                    message: "invalid ephemeral x25519 public key length".into(),
                })?;
        let eph_pk = X25519Public::from(eph_arr);
        let x25519_ss = self.x25519_sk.diffie_hellman(&eph_pk);

        let ct_arr: [u8; ml_kem_1024::CT_LEN] =
            envelope.ml_kem_1024_ct.as_slice().try_into().map_err(|_| {
                NativeModuleError::Crypto {
                    message: "invalid ml-kem-1024 ciphertext length".into(),
                }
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
        let nonce_arr: [u8; 12] =
            envelope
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
    let pk_arr: [u8; 32] =
        recipient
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
    let ek =
        ml_kem_1024::EncapsKey::try_from_bytes(ek_arr).map_err(|_| NativeModuleError::Crypto {
            message: "invalid ml-kem-1024 encaps key encoding".into(),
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

fn derive_hybrid_aes256_key(
    x25519_ss: &[u8],
    ml_kem_ss: &[u8],
) -> Result<[u8; 32], NativeModuleError> {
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
mod tests;
