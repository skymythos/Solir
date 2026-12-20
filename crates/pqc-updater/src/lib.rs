//! Solir INV-11 PQC Update Security Crate (Research Blueprint §6.3)
//! Enforces TUF 4-role supply-chain protection (anti-rollback, anti-freeze,
//! anti-mix-and-match snapshot SHA-512, exact-size anti-endless-data) AND
//! real cryptographic Hybrid Dual-Signature verification:
//! classical Ed25519 + post-quantum NIST FIPS 204 ML-DSA-87.

use std::fs;
use std::path::Path;

use ed25519_dalek::{Signature as Ed25519Sig, Signer as EdSigner, SigningKey, Verifier as EdVerifier, VerifyingKey};
use fips204::ml_dsa_87;
use fips204::traits::{SerDes, Signer as MlDsaSigner, Verifier as MlDsaVerifier};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256, Sha512};

uniffi::setup_scaffolding!();

const SIGNING_DOMAIN_CONTEXT: &[u8] = b"solir-tuf-pqc-v1";

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error, Serialize, Deserialize, uniffi::Error)]
#[uniffi(flat_error)]
pub enum UpdateError {
    #[error("rollback detected: current={current}, incoming={incoming}")]
    RollbackDetected { current: u64, incoming: u64 },
    #[error("manifest sequence rollback: last={last_seq}, incoming={incoming_seq}")]
    ManifestSequenceRollback { last_seq: u64, incoming_seq: u64 },
    #[error("metadata expired: expires_unix={expires_unix}, now_unix={now_unix}")]
    MetadataExpired { expires_unix: u64, now_unix: u64 },
    #[error("exact size mismatch: expected={expected}, actual={actual}")]
    ExactSizeMismatch { expected: u64, actual: u64 },
    #[error("sha256 digest mismatch")]
    DigestMismatch,
    #[error("snapshot sha512 mix-and-match mismatch")]
    SnapshotMixAndMatch,
    #[error("missing ed25519 signature")]
    MissingEd25519Signature,
    #[error("missing ml-dsa-87 signature")]
    MissingMlDsa87Signature,
    #[error("invalid ed25519 public key or signature")]
    InvalidEd25519Signature,
    #[error("invalid ml-dsa-87 public key or signature")]
    InvalidMlDsa87Signature,
    #[error("io error: {message}")]
    Io { message: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
#[serde(rename_all = "camelCase")]
pub struct TufTargetManifest {
    pub version: u64,
    pub manifest_seq: u64,
    pub expires_unix: u64,
    pub expected_bytes: u64,
    pub sha256_hex: String,
    pub snapshot_sha512_hex: String,
    pub ed25519_sig: Vec<u8>,
    pub ml_dsa_87_sig: Vec<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
#[serde(rename_all = "camelCase")]
pub struct HybridPublicKeySet {
    pub ed25519_pk: Vec<u8>,
    pub ml_dsa_87_pk: Vec<u8>,
}

pub trait HybridSignatureVerifier {
    fn verify_ed25519(&self, message: &[u8], sig: &[u8]) -> bool;
    fn verify_ml_dsa_87(&self, message: &[u8], sig: &[u8]) -> bool;
}

/// Real cryptographic Hybrid Ed25519 + NIST FIPS 204 ML-DSA-87 verifier.
pub struct CryptoHybridVerifier {
    ed25519_pk: VerifyingKey,
    ml_dsa_87_pk: ml_dsa_87::PublicKey,
}

impl CryptoHybridVerifier {
    pub fn from_public_keys(keys: &HybridPublicKeySet) -> Result<Self, UpdateError> {
        let ed_arr: [u8; 32] = keys
            .ed25519_pk
            .as_slice()
            .try_into()
            .map_err(|_| UpdateError::InvalidEd25519Signature)?;
        let ed25519_pk = VerifyingKey::from_bytes(&ed_arr)
            .map_err(|_| UpdateError::InvalidEd25519Signature)?;

        let ml_arr: [u8; ml_dsa_87::PK_LEN] = keys
            .ml_dsa_87_pk
            .as_slice()
            .try_into()
            .map_err(|_| UpdateError::InvalidMlDsa87Signature)?;
        let ml_dsa_87_pk = ml_dsa_87::PublicKey::try_from_bytes(ml_arr)
            .map_err(|_| UpdateError::InvalidMlDsa87Signature)?;

        Ok(Self {
            ed25519_pk,
            ml_dsa_87_pk,
        })
    }
}

impl HybridSignatureVerifier for CryptoHybridVerifier {
    fn verify_ed25519(&self, message: &[u8], sig: &[u8]) -> bool {
        let Ok(sig_arr) = <[u8; 64]>::try_from(sig) else {
            return false;
        };
        let signature = Ed25519Sig::from_bytes(&sig_arr);
        self.ed25519_pk.verify(message, &signature).is_ok()
    }

    fn verify_ml_dsa_87(&self, message: &[u8], sig: &[u8]) -> bool {
        let Ok(sig_arr) = <[u8; ml_dsa_87::SIG_LEN]>::try_from(sig) else {
            return false;
        };
        self.ml_dsa_87_pk
            .verify(message, &sig_arr, SIGNING_DOMAIN_CONTEXT)
    }
}

/// Keypair generator & release signer for CI/CD and verification tests.
pub struct HybridReleaseSigner {
    ed_sk: SigningKey,
    ml_pk: ml_dsa_87::PublicKey,
    ml_sk: ml_dsa_87::PrivateKey,
}

impl HybridReleaseSigner {
    pub fn generate() -> Result<Self, UpdateError> {
        let mut rng = rand_core::OsRng;
        let ed_sk = SigningKey::generate(&mut rng);
        let (ml_pk, ml_sk) = ml_dsa_87::try_keygen()
            .map_err(|_| UpdateError::InvalidMlDsa87Signature)?;
        Ok(Self { ed_sk, ml_pk, ml_sk })
    }

    pub fn from_seeds(ed25519_seed: [u8; 32], ml_dsa_87_seed: [u8; 32]) -> Result<Self, UpdateError> {
        struct SeedRng {
            seed: [u8; 32],
            counter: u64,
        }
        impl rand_core::RngCore for SeedRng {
            fn next_u32(&mut self) -> u32 {
                let mut buf = [0u8; 4];
                self.fill_bytes(&mut buf);
                u32::from_le_bytes(buf)
            }
            fn next_u64(&mut self) -> u64 {
                let mut buf = [0u8; 8];
                self.fill_bytes(&mut buf);
                u64::from_le_bytes(buf)
            }
            fn fill_bytes(&mut self, dest: &mut [u8]) {
                let mut written = 0;
                while written < dest.len() {
                    let mut h = Sha256::new();
                    h.update(self.seed);
                    h.update(self.counter.to_le_bytes());
                    self.counter += 1;
                    let block = h.finalize();
                    let take = (dest.len() - written).min(block.len());
                    dest[written..written + take].copy_from_slice(&block[..take]);
                    written += take;
                }
            }
            fn try_fill_bytes(&mut self, dest: &mut [u8]) -> Result<(), rand_core::Error> {
                self.fill_bytes(dest);
                Ok(())
            }
        }
        impl rand_core::CryptoRng for SeedRng {}

        let ed_sk = SigningKey::from_bytes(&ed25519_seed);
        let mut rng = SeedRng {
            seed: ml_dsa_87_seed,
            counter: 0,
        };
        let (ml_pk, ml_sk) = ml_dsa_87::try_keygen_with_rng(&mut rng)
            .map_err(|_| UpdateError::InvalidMlDsa87Signature)?;
        Ok(Self { ed_sk, ml_pk, ml_sk })
    }

    pub fn public_keys(&self) -> HybridPublicKeySet {
        HybridPublicKeySet {
            ed25519_pk: self.ed_sk.verifying_key().to_bytes().to_vec(),
            ml_dsa_87_pk: self.ml_pk.clone().into_bytes().to_vec(),
        }
    }

    pub fn sign_manifest(
        &self,
        version: u64,
        manifest_seq: u64,
        expires_unix: u64,
        payload: &[u8],
    ) -> Result<TufTargetManifest, UpdateError> {
        let sha256 = sha256_hex(payload);
        let snap512 = compute_snapshot_sha512(version, manifest_seq, expires_unix, payload);
        let signing_msg = canonical_signing_bytes(version, manifest_seq, expires_unix, &sha256, &snap512);

        let ed_sig = self.ed_sk.sign(&signing_msg).to_bytes().to_vec();
        let ml_sig = self
            .ml_sk
            .try_sign(&signing_msg, SIGNING_DOMAIN_CONTEXT)
            .map_err(|_| UpdateError::InvalidMlDsa87Signature)?
            .to_vec();

        Ok(TufTargetManifest {
            version,
            manifest_seq,
            expires_unix,
            expected_bytes: payload.len() as u64,
            sha256_hex: sha256,
            snapshot_sha512_hex: snap512,
            ed25519_sig: ed_sig,
            ml_dsa_87_sig: ml_sig,
        })
    }
}

pub fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hex::encode(hasher.finalize())
}

pub fn sha512_hex(data: &[u8]) -> String {
    let mut hasher = Sha512::new();
    hasher.update(data);
    hex::encode(hasher.finalize())
}

pub fn compute_snapshot_sha512(
    version: u64,
    manifest_seq: u64,
    expires_unix: u64,
    payload: &[u8],
) -> String {
    let mut hasher = Sha512::new();
    hasher.update(b"solir-snapshot-v1:");
    hasher.update(version.to_be_bytes());
    hasher.update(manifest_seq.to_be_bytes());
    hasher.update(expires_unix.to_be_bytes());
    hasher.update((payload.len() as u64).to_be_bytes());
    hasher.update(payload);
    hex::encode(hasher.finalize())
}

pub fn canonical_signing_bytes(
    version: u64,
    manifest_seq: u64,
    expires_unix: u64,
    sha256: &str,
    snapshot_sha512: &str,
) -> Vec<u8> {
    format!(
        "solir-tuf-v1|v={version}|seq={manifest_seq}|exp={expires_unix}|sha256={sha256}|snap512={snapshot_sha512}"
    )
    .into_bytes()
}

/// Validates a staged update payload against all 4 TUF defenses AND requires
/// BOTH classical Ed25519 AND post-quantum ML-DSA-87 signatures to pass.
pub fn verify_staged_update<V: HybridSignatureVerifier>(
    manifest: &TufTargetManifest,
    payload: &[u8],
    current_version: u64,
    last_manifest_seq: u64,
    now_unix: u64,
    verifier: &V,
) -> Result<(), UpdateError> {
    if manifest.version <= current_version {
        return Err(UpdateError::RollbackDetected {
            current: current_version,
            incoming: manifest.version,
        });
    }
    if manifest.manifest_seq <= last_manifest_seq {
        return Err(UpdateError::ManifestSequenceRollback {
            last_seq: last_manifest_seq,
            incoming_seq: manifest.manifest_seq,
        });
    }
    if manifest.expires_unix <= now_unix {
        return Err(UpdateError::MetadataExpired {
            expires_unix: manifest.expires_unix,
            now_unix,
        });
    }
    if payload.len() as u64 != manifest.expected_bytes {
        return Err(UpdateError::ExactSizeMismatch {
            expected: manifest.expected_bytes,
            actual: payload.len() as u64,
        });
    }
    if manifest.ed25519_sig.is_empty() {
        return Err(UpdateError::MissingEd25519Signature);
    }
    if manifest.ml_dsa_87_sig.is_empty() {
        return Err(UpdateError::MissingMlDsa87Signature);
    }
    let computed_sha256 = sha256_hex(payload);
    if computed_sha256 != manifest.sha256_hex {
        return Err(UpdateError::DigestMismatch);
    }
    let computed_snap = compute_snapshot_sha512(
        manifest.version,
        manifest.manifest_seq,
        manifest.expires_unix,
        payload,
    );
    if computed_snap != manifest.snapshot_sha512_hex {
        return Err(UpdateError::SnapshotMixAndMatch);
    }

    let signing_msg = canonical_signing_bytes(
        manifest.version,
        manifest.manifest_seq,
        manifest.expires_unix,
        &manifest.sha256_hex,
        &manifest.snapshot_sha512_hex,
    );
    if !verifier.verify_ed25519(&signing_msg, &manifest.ed25519_sig) {
        return Err(UpdateError::InvalidEd25519Signature);
    }
    if !verifier.verify_ml_dsa_87(&signing_msg, &manifest.ml_dsa_87_sig) {
        return Err(UpdateError::InvalidMlDsa87Signature);
    }
    Ok(())
}

/// UniFFI-exported verification entry point shared across iOS (Swift), Android (Kotlin), and Desktop.
#[uniffi::export]
pub fn verify_pqc_update_bundle(
    keys: HybridPublicKeySet,
    manifest: TufTargetManifest,
    payload: Vec<u8>,
    current_version: u64,
    last_manifest_seq: u64,
    now_unix: u64,
) -> Result<(), UpdateError> {
    let verifier = CryptoHybridVerifier::from_public_keys(&keys)?;
    verify_staged_update(
        &manifest,
        &payload,
        current_version,
        last_manifest_seq,
        now_unix,
        &verifier,
    )
}

/// Atomically stages a verified Web OTA bundle and records rollback pointer (Research §6.3).
#[uniffi::export]
pub fn stage_verified_ota_bundle(
    ota_root_dir: String,
    keys: HybridPublicKeySet,
    manifest: TufTargetManifest,
    payload: Vec<u8>,
    current_version: u64,
    last_manifest_seq: u64,
    now_unix: u64,
) -> Result<String, UpdateError> {
    verify_pqc_update_bundle(
        keys,
        manifest.clone(),
        payload.clone(),
        current_version,
        last_manifest_seq,
        now_unix,
    )?;

    let root = Path::new(&ota_root_dir);
    let release_dir = root.join(format!("v{}-seq{}", manifest.version, manifest.manifest_seq));
    fs::create_dir_all(&release_dir).map_err(|e| UpdateError::Io {
        message: e.to_string(),
    })?;

    let tmp_path = release_dir.join("bundle.bin.tmp");
    let final_path = release_dir.join("bundle.bin");
    fs::write(&tmp_path, &payload).map_err(|e| UpdateError::Io {
        message: e.to_string(),
    })?;
    fs::rename(&tmp_path, &final_path).map_err(|e| UpdateError::Io {
        message: e.to_string(),
    })?;

    let active_marker = root.join("active_version.txt");
    let prev_marker = root.join("previous_version.txt");
    if let Ok(prev) = fs::read_to_string(&active_marker) {
        let _ = fs::write(&prev_marker, prev);
    }
    fs::write(&active_marker, release_dir.to_string_lossy().as_bytes()).map_err(|e| {
        UpdateError::Io {
            message: e.to_string(),
        }
    })?;

    Ok(final_path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_nist_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn real_ed25519_and_ml_dsa_87_hybrid_verification_and_tuf_defenses() {
        let signer = HybridReleaseSigner::generate().expect("generate hybrid keys");
        let pub_keys = signer.public_keys();
        assert_eq!(pub_keys.ed25519_pk.len(), 32);
        assert_eq!(pub_keys.ml_dsa_87_pk.len(), ml_dsa_87::PK_LEN);

        let payload = b"solir-release-bundle-v2-signed-with-real-pqc";
        let manifest = signer
            .sign_manifest(2, 10, 2_000_000_000, payload)
            .expect("sign manifest");
        assert_eq!(manifest.ed25519_sig.len(), 64);
        assert_eq!(manifest.ml_dsa_87_sig.len(), ml_dsa_87::SIG_LEN);

        // 1. Valid real dual-signature passes
        assert_eq!(
            verify_pqc_update_bundle(
                pub_keys.clone(),
                manifest.clone(),
                payload.to_vec(),
                1,
                9,
                1_900_000_000
            ),
            Ok(())
        );

        // 2. Anti-rollback (version)
        assert_eq!(
            verify_pqc_update_bundle(
                pub_keys.clone(),
                manifest.clone(),
                payload.to_vec(),
                2,
                9,
                1_900_000_000
            ),
            Err(UpdateError::RollbackDetected {
                current: 2,
                incoming: 2
            })
        );

        // 3. Anti-rollback (manifest_seq)
        assert_eq!(
            verify_pqc_update_bundle(
                pub_keys.clone(),
                manifest.clone(),
                payload.to_vec(),
                1,
                10,
                1_900_000_000
            ),
            Err(UpdateError::ManifestSequenceRollback {
                last_seq: 10,
                incoming_seq: 10
            })
        );

        // 4. Freeze protection
        assert_eq!(
            verify_pqc_update_bundle(
                pub_keys.clone(),
                manifest.clone(),
                payload.to_vec(),
                1,
                9,
                2_000_000_001
            ),
            Err(UpdateError::MetadataExpired {
                expires_unix: 2_000_000_000,
                now_unix: 2_000_000_001
            })
        );

        // 5. Tampered Ed25519 signature MUST fail even if ML-DSA-87 is valid
        let mut bad_ed = manifest.clone();
        bad_ed.ed25519_sig[0] ^= 0xff;
        assert_eq!(
            verify_pqc_update_bundle(
                pub_keys.clone(),
                bad_ed,
                payload.to_vec(),
                1,
                9,
                1_900_000_000
            ),
            Err(UpdateError::InvalidEd25519Signature)
        );

        // 6. Tampered ML-DSA-87 signature MUST fail even if Ed25519 is valid
        let mut bad_ml = manifest.clone();
        bad_ml.ml_dsa_87_sig[0] ^= 0xff;
        assert_eq!(
            verify_pqc_update_bundle(
                pub_keys.clone(),
                bad_ml,
                payload.to_vec(),
                1,
                9,
                1_900_000_000
            ),
            Err(UpdateError::InvalidMlDsa87Signature)
        );

        // 7. Endless data / exact size check
        let mut oversized = payload.to_vec();
        oversized.push(0x00);
        assert_eq!(
            verify_pqc_update_bundle(pub_keys, manifest, oversized, 1, 9, 1_900_000_000),
            Err(UpdateError::ExactSizeMismatch {
                expected: payload.len() as u64,
                actual: (payload.len() + 1) as u64,
            })
        );
    }

    #[test]
    fn atomic_ota_bundle_staging_writes_active_and_previous_markers() {
        let signer = HybridReleaseSigner::generate().unwrap();
        let keys = signer.public_keys();
        let tmp_dir = std::env::temp_dir().join(format!(
            "solir-ota-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp_dir);

        let p1 = b"web-bundle-v1";
        let m1 = signer.sign_manifest(2, 1, 2_000_000_000, p1).unwrap();
        let path1 = stage_verified_ota_bundle(
            tmp_dir.to_string_lossy().into_owned(),
            keys.clone(),
            m1,
            p1.to_vec(),
            1,
            0,
            1_900_000_000,
        )
        .unwrap();
        assert_eq!(fs::read(&path1).unwrap(), p1);

        let p2 = b"web-bundle-v2";
        let m2 = signer.sign_manifest(3, 2, 2_000_000_000, p2).unwrap();
        let path2 = stage_verified_ota_bundle(
            tmp_dir.to_string_lossy().into_owned(),
            keys,
            m2,
            p2.to_vec(),
            2,
            1,
            1_900_000_000,
        )
        .unwrap();
        assert_eq!(fs::read(&path2).unwrap(), p2);
        assert!(tmp_dir.join("previous_version.txt").exists());
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn go_circl_fips204_ml_dsa_87_cross_language_vector_verifies() {
        let raw = include_str!("../../../internal/plugins/testdata/fips204_mldsa87_cross_vector.txt");
        let mut message = "";
        let mut pubkey_hex = "";
        let mut sig_hex = "";
        for line in raw.lines() {
            if let Some((k, v)) = line.split_once('=') {
                match k {
                    "message" => message = v,
                    "pubkey_hex" => pubkey_hex = v,
                    "sig_hex" => sig_hex = v,
                    _ => {}
                }
            }
        }
        assert!(!message.is_empty());
        assert!(!pubkey_hex.is_empty());
        assert!(!sig_hex.is_empty());

        let pk_vec = hex::decode(pubkey_hex).expect("decode go ml-dsa-87 pubkey hex");
        let pk_arr: [u8; ml_dsa_87::PK_LEN] = pk_vec
            .as_slice()
            .try_into()
            .expect("go ml-dsa-87 pubkey length must match FIPS 204 PK_LEN");
        let pk = ml_dsa_87::PublicKey::try_from_bytes(pk_arr)
            .expect("fips204 must accept go circl ml-dsa-87 public key");

        let sig_vec = hex::decode(sig_hex).expect("decode go ml-dsa-87 signature hex");
        let sig_arr: [u8; ml_dsa_87::SIG_LEN] = sig_vec
            .as_slice()
            .try_into()
            .expect("go ml-dsa-87 signature length must match FIPS 204 SIG_LEN");

        assert!(pk.verify(message.as_bytes(), &sig_arr, b""));

        for flip_idx in [0, ml_dsa_87::SIG_LEN / 2, ml_dsa_87::SIG_LEN - 1] {
            let mut tampered = sig_arr;
            tampered[flip_idx] ^= 0x01;
            assert!(!pk.verify(message.as_bytes(), &tampered, b""));
        }

        let mut tampered_msg = message.as_bytes().to_vec();
        let last = tampered_msg.len() - 1;
        tampered_msg[last] ^= 0x01;
        assert!(!pk.verify(&tampered_msg, &sig_arr, b""));

        assert!(!pk.verify(message.as_bytes(), &sig_arr, b"wrong-ctx"));
    }
}
