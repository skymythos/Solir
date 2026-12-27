use super::{current_unix_seconds, CliManifest, ParsedArgs};
use pqc_updater::{
    verify_pqc_update_bundle, HybridPublicKeySet, HybridReleaseSigner, TufTargetManifest,
};
use std::fs;
use std::io::Read;

impl CliManifest {
    pub(super) fn signed(
        manifest: TufTargetManifest,
        pub_keys: &HybridPublicKeySet,
        version_label: String,
        bundle_path: String,
    ) -> Self {
        CliManifest {
            version: manifest.version,
            version_label,
            manifest_seq: manifest.manifest_seq,
            expires_unix: manifest.expires_unix,
            expected_bytes: manifest.expected_bytes,
            sha256_hex: manifest.sha256_hex,
            snapshot_sha512_hex: manifest.snapshot_sha512_hex,
            ed25519_sig_hex: hex::encode(&manifest.ed25519_sig),
            ml_dsa_87_sig_hex: hex::encode(&manifest.ml_dsa_87_sig),
            ed25519_pub_hex: hex::encode(&pub_keys.ed25519_pk),
            ml_dsa_87_pub_hex: hex::encode(&pub_keys.ml_dsa_87_pk),
            payload_hex: String::new(),
            bundle_path,
        }
    }
}

pub(super) fn signer_from_stdin(mut source: impl Read) -> Result<HybridReleaseSigner, String> {
    let mut ed_seed = [0u8; 32];
    let mut ml_seed = [0u8; 32];
    let mut extra = [0u8; 1];
    let len = source
        .read_exact(&mut ed_seed)
        .and_then(|_| source.read_exact(&mut ml_seed))
        .and_then(|_| source.read(&mut extra));
    if !matches!(len, Ok(0)) {
        return Err(
            "expected exactly 32 raw Ed25519 bytes followed by 32 raw ML-DSA-87 bytes".into(),
        );
    }
    Ok(HybridReleaseSigner::from_seeds(&ed_seed, &ml_seed))
}

pub(super) fn run_sign_manifest(parsed: &ParsedArgs, source: impl Read) -> Result<String, String> {
    if !parsed.seeds_stdin {
        return Err("sign-manifest requires --seeds-stdin".into());
    }
    let bundle_path = parsed
        .bundle_path
        .as_ref()
        .or(parsed.payload_path.as_ref())
        .ok_or_else(|| "sign-manifest requires --bundle <path>".to_string())?;
    let payload =
        fs::read(bundle_path).map_err(|e| format!("read bundle {}: {e}", bundle_path.display()))?;
    let version = parsed
        .version
        .ok_or_else(|| "sign-manifest requires --version".to_string())?;
    let seq = parsed
        .seq
        .ok_or_else(|| "sign-manifest requires --seq".to_string())?;
    let now = current_unix_seconds();
    let expires_unix = parsed.expires_unix.unwrap_or(now + 30 * 24 * 3600);
    let version_label = parsed
        .version_label
        .clone()
        .unwrap_or_else(|| format!("v{version}"));
    let signer = signer_from_stdin(source)?;
    let pub_keys = signer.public_keys();
    let manifest = signer
        .sign_manifest(version, seq, expires_unix, &payload)
        .map_err(|e| e.to_string())?;
    verify_pqc_update_bundle(
        pub_keys.clone(),
        manifest.clone(),
        payload,
        version.saturating_sub(1),
        seq.saturating_sub(1),
        now,
    )
    .map_err(|e| format!("roundtrip verify failed: {e}"))?;
    let cli_manifest = CliManifest::signed(
        manifest,
        &pub_keys,
        version_label,
        bundle_path.to_string_lossy().into_owned(),
    );
    let json = serde_json::to_string_pretty(&cli_manifest)
        .map_err(|e| format!("serialize manifest: {e}"))?;
    if let Some(out_path) = &parsed.out_path {
        fs::write(out_path, &json)
            .map_err(|e| format!("write manifest {}: {e}", out_path.display()))?;
    }
    Ok(json)
}
