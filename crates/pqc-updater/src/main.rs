use std::env;
use std::fs;
use std::io::{self, Read};
use std::path::PathBuf;
use std::process;
use std::time::{SystemTime, UNIX_EPOCH};

use pqc_updater::{
    canonical_signing_bytes, stage_verified_ota_bundle, verify_pqc_update_bundle,
    CryptoHybridVerifier, HybridPublicKeySet, HybridReleaseSigner, HybridSignatureVerifier,
    TufTargetManifest, UpdateError,
};
use serde::{Deserialize, Serialize};

const VERIFIER_ID: &str = "rust-pqc-updater";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CliManifest {
    #[serde(default)]
    version: u64,
    #[serde(default, alias = "version_label")]
    version_label: String,
    #[serde(default, alias = "manifest_seq")]
    manifest_seq: u64,
    #[serde(default, alias = "expires_unix")]
    expires_unix: u64,
    #[serde(default, alias = "expected_bytes")]
    expected_bytes: u64,
    #[serde(default, alias = "sha256_hex")]
    sha256_hex: String,
    #[serde(default, alias = "snapshot_sha512_hex")]
    snapshot_sha512_hex: String,
    #[serde(default, alias = "ed25519_sig_hex")]
    ed25519_sig_hex: String,
    #[serde(default, alias = "ml_dsa_87_sig_hex")]
    ml_dsa_87_sig_hex: String,
    #[serde(default, alias = "ed25519_pub_hex")]
    ed25519_pub_hex: String,
    #[serde(default, alias = "ml_dsa_87_pub_hex")]
    ml_dsa_87_pub_hex: String,
    #[serde(default, alias = "payload_hex")]
    payload_hex: String,
    #[serde(default, alias = "bundle_path")]
    bundle_path: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CliRequest {
    #[serde(default)]
    manifest: CliManifest,
    #[serde(default, alias = "payload_path")]
    payload_path: String,
    #[serde(default, alias = "payload_hex")]
    payload_hex: String,
    #[serde(default, alias = "current_version")]
    current_version: u64,
    #[serde(default, alias = "last_manifest_seq")]
    last_manifest_seq: u64,
    #[serde(default, alias = "now_unix")]
    now_unix: u64,
    #[serde(default, alias = "ed25519_pub_hex")]
    ed25519_pub_hex: String,
    #[serde(default, alias = "ml_dsa_87_pub_hex")]
    ml_dsa_87_pub_hex: String,
    #[serde(default, alias = "ed25519_sig_hex")]
    ed25519_sig_hex: String,
    #[serde(default, alias = "ml_dsa_87_sig_hex")]
    ml_dsa_87_sig_hex: String,
    #[serde(default, alias = "state_dir")]
    state_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CliResponse {
    ok: bool,
    verifier: String,
    verified_dual_pqc: bool,
    version: u64,
    #[serde(skip_serializing_if = "String::is_empty", default)]
    version_label: String,
    manifest_seq: u64,
    staged: bool,
    #[serde(skip_serializing_if = "String::is_empty", default)]
    staged_path: String,
    #[serde(skip_serializing_if = "String::is_empty", default)]
    stage_dir: String,
    status: String,
    #[serde(skip_serializing_if = "String::is_empty", default)]
    error_code: String,
    detail: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Subcommand {
    Verify,
    Stage,
    SignManifest,
}

struct ParsedArgs {
    subcommand: Subcommand,
    request_path: Option<PathBuf>,
    manifest_path: Option<PathBuf>,
    payload_path: Option<PathBuf>,
    bundle_path: Option<PathBuf>,
    out_path: Option<PathBuf>,
    state_dir: Option<PathBuf>,
    version: Option<u64>,
    version_label: Option<String>,
    seq: Option<u64>,
    expires_unix: Option<u64>,
    current_version: Option<u64>,
    last_manifest_seq: Option<u64>,
    now_unix: Option<u64>,
    ed25519_pub: Option<String>,
    ml_dsa_87_pub: Option<String>,
    ed25519_sig: Option<String>,
    ml_dsa_87_sig: Option<String>,
    seeds_stdin: bool,
}

fn parse_version_u64(raw: &str) -> Result<u64, String> {
    let trimmed = raw.trim().trim_start_matches('v');
    if trimmed.is_empty() {
        return Err("version cannot be empty".to_string());
    }
    if let Ok(num) = trimmed.parse::<u64>() {
        return Ok(num);
    }
    let parts: Vec<&str> = trimmed.split('.').collect();
    if parts.len() != 3 {
        return Err(format!("invalid version format: {raw}"));
    }
    let major = parts[0]
        .parse::<u64>()
        .map_err(|_| format!("invalid major version: {raw}"))?;
    let minor = parts[1]
        .parse::<u64>()
        .map_err(|_| format!("invalid minor version: {raw}"))?;
    let patch = parts[2]
        .parse::<u64>()
        .map_err(|_| format!("invalid patch version: {raw}"))?;
    Ok(major * 1_000_000 + minor * 1_000 + patch)
}

fn take_flag_value(args: &[String], idx: &mut usize, flag: &str) -> Result<String, String> {
    let next = *idx + 1;
    let Some(val) = args.get(next) else {
        return Err(format!("missing value for {flag}"));
    };
    *idx = next;
    Ok(val.clone())
}

fn parse_cli_args(args: &[String]) -> Result<ParsedArgs, String> {
    let Some(cmd) = args.first() else {
        return Err("usage: solir-pqc-updater <verify|stage|sign-manifest> [flags]".to_string());
    };
    let subcommand = match cmd.as_str() {
        "verify" => Subcommand::Verify,
        "stage" => Subcommand::Stage,
        "sign-manifest" => Subcommand::SignManifest,
        other => return Err(format!("unsupported subcommand: {other}")),
    };
    let mut parsed = ParsedArgs {
        subcommand,
        request_path: None,
        manifest_path: None,
        payload_path: None,
        bundle_path: None,
        out_path: None,
        state_dir: None,
        version: None,
        version_label: None,
        seq: None,
        expires_unix: None,
        current_version: None,
        last_manifest_seq: None,
        now_unix: None,
        ed25519_pub: None,
        ml_dsa_87_pub: None,
        ed25519_sig: None,
        ml_dsa_87_sig: None,
        seeds_stdin: false,
    };
    let mut i = 1;
    while i < args.len() {
        let flag = args[i].as_str();
        match flag {
            "--request" => {
                parsed.request_path = Some(PathBuf::from(take_flag_value(args, &mut i, flag)?));
            }
            "--manifest" => {
                parsed.manifest_path = Some(PathBuf::from(take_flag_value(args, &mut i, flag)?));
            }
            "--payload" => {
                parsed.payload_path = Some(PathBuf::from(take_flag_value(args, &mut i, flag)?));
            }
            "--bundle" => {
                parsed.bundle_path = Some(PathBuf::from(take_flag_value(args, &mut i, flag)?));
            }
            "--out" => {
                parsed.out_path = Some(PathBuf::from(take_flag_value(args, &mut i, flag)?));
            }
            "--state-dir" => {
                parsed.state_dir = Some(PathBuf::from(take_flag_value(args, &mut i, flag)?));
            }
            "--version" => {
                let raw = take_flag_value(args, &mut i, flag)?;
                parsed.version = Some(parse_version_u64(&raw)?);
            }
            "--version-label" => {
                parsed.version_label = Some(take_flag_value(args, &mut i, flag)?);
            }
            "--seq" => {
                let raw = take_flag_value(args, &mut i, flag)?;
                let seq = raw
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --seq: {raw}"))?;
                parsed.seq = Some(seq);
            }
            "--expires-unix" => {
                let raw = take_flag_value(args, &mut i, flag)?;
                let ts = raw
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --expires-unix: {raw}"))?;
                parsed.expires_unix = Some(ts);
            }
            "--current-version" => {
                let raw = take_flag_value(args, &mut i, flag)?;
                parsed.current_version = Some(parse_version_u64(&raw)?);
            }
            "--last-manifest-seq" => {
                let raw = take_flag_value(args, &mut i, flag)?;
                let seq = raw
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --last-manifest-seq: {raw}"))?;
                parsed.last_manifest_seq = Some(seq);
            }
            "--now-unix" => {
                let raw = take_flag_value(args, &mut i, flag)?;
                let ts = raw
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --now-unix: {raw}"))?;
                parsed.now_unix = Some(ts);
            }
            "--ed25519-pub" => {
                parsed.ed25519_pub = Some(take_flag_value(args, &mut i, flag)?);
            }
            "--ml-dsa-87-pub" => {
                parsed.ml_dsa_87_pub = Some(take_flag_value(args, &mut i, flag)?);
            }
            "--ed25519-sig" => {
                parsed.ed25519_sig = Some(take_flag_value(args, &mut i, flag)?);
            }
            "--ml-dsa-87-sig" => {
                parsed.ml_dsa_87_sig = Some(take_flag_value(args, &mut i, flag)?);
            }
            "--seeds-stdin" if subcommand == Subcommand::SignManifest => {
                parsed.seeds_stdin = true;
            }
            other => return Err(format!("unknown flag: {other}")),
        }
        i += 1;
    }
    Ok(parsed)
}

fn non_empty(primary: &str, fallback: &str) -> String {
    let trimmed = primary.trim();
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }
    fallback.trim().to_string()
}

fn current_unix_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn load_request(parsed: &ParsedArgs) -> Result<CliRequest, String> {
    let mut req = if let Some(req_path) = &parsed.request_path {
        let raw = fs::read_to_string(req_path)
            .map_err(|e| format!("read request {}: {e}", req_path.display()))?;
        serde_json::from_str::<CliRequest>(&raw)
            .map_err(|e| format!("parse request json: {e}"))?
    } else {
        CliRequest::default()
    };

    if let Some(manifest_path) = &parsed.manifest_path {
        let raw = fs::read_to_string(manifest_path)
            .map_err(|e| format!("read manifest {}: {e}", manifest_path.display()))?;
        req.manifest = serde_json::from_str::<CliManifest>(&raw)
            .map_err(|e| format!("parse manifest json: {e}"))?;
    }
    if let Some(p) = &parsed.payload_path {
        req.payload_path = p.to_string_lossy().into_owned();
    }
    if let Some(dir) = &parsed.state_dir {
        req.state_dir = dir.to_string_lossy().into_owned();
    }
    if let Some(v) = parsed.current_version {
        req.current_version = v;
    }
    if let Some(seq) = parsed.last_manifest_seq {
        req.last_manifest_seq = seq;
    }
    if let Some(ts) = parsed.now_unix {
        req.now_unix = ts;
    }
    if let Some(v) = &parsed.ed25519_pub {
        req.ed25519_pub_hex = v.clone();
    }
    if let Some(v) = &parsed.ml_dsa_87_pub {
        req.ml_dsa_87_pub_hex = v.clone();
    }
    if let Some(v) = &parsed.ed25519_sig {
        req.ed25519_sig_hex = v.clone();
    }
    if let Some(v) = &parsed.ml_dsa_87_sig {
        req.ml_dsa_87_sig_hex = v.clone();
    }
    if req.now_unix == 0 {
        req.now_unix = current_unix_seconds();
    }
    Ok(req)
}

fn build_keys_and_manifest(req: &CliRequest) -> Result<(HybridPublicKeySet, TufTargetManifest), UpdateError> {
    let ed_pub_hex = non_empty(&req.ed25519_pub_hex, &req.manifest.ed25519_pub_hex);
    let ml_pub_hex = non_empty(&req.ml_dsa_87_pub_hex, &req.manifest.ml_dsa_87_pub_hex);
    let ed_sig_hex = non_empty(&req.ed25519_sig_hex, &req.manifest.ed25519_sig_hex);
    let ml_sig_hex = non_empty(&req.ml_dsa_87_sig_hex, &req.manifest.ml_dsa_87_sig_hex);

    let ed25519_pk = hex::decode(ed_pub_hex).map_err(|_| UpdateError::InvalidEd25519Signature)?;
    let ml_dsa_87_pk = hex::decode(ml_pub_hex).map_err(|_| UpdateError::InvalidMlDsa87Signature)?;
    let ed25519_sig = if ed_sig_hex.is_empty() {
        Vec::new()
    } else {
        hex::decode(ed_sig_hex).map_err(|_| UpdateError::InvalidEd25519Signature)?
    };
    let ml_dsa_87_sig = if ml_sig_hex.is_empty() {
        Vec::new()
    } else {
        hex::decode(ml_sig_hex).map_err(|_| UpdateError::InvalidMlDsa87Signature)?
    };

    let keys = HybridPublicKeySet {
        ed25519_pk,
        ml_dsa_87_pk,
    };
    let manifest = TufTargetManifest {
        version: req.manifest.version,
        manifest_seq: req.manifest.manifest_seq,
        expires_unix: req.manifest.expires_unix,
        expected_bytes: req.manifest.expected_bytes,
        sha256_hex: req.manifest.sha256_hex.trim().to_ascii_lowercase(),
        snapshot_sha512_hex: req.manifest.snapshot_sha512_hex.trim().to_ascii_lowercase(),
        ed25519_sig,
        ml_dsa_87_sig,
    };
    Ok((keys, manifest))
}

fn load_optional_payload(req: &CliRequest) -> Result<Option<Vec<u8>>, UpdateError> {
    let payload_path = non_empty(&req.payload_path, &req.manifest.bundle_path);
    if !payload_path.is_empty() {
        let bytes = fs::read(&payload_path).map_err(|e| UpdateError::Io {
            message: format!("read payload {payload_path}: {e}"),
        })?;
        return Ok(Some(bytes));
    }
    let payload_hex = non_empty(&req.payload_hex, &req.manifest.payload_hex);
    if !payload_hex.is_empty() {
        let bytes = hex::decode(payload_hex).map_err(|e| UpdateError::Io {
            message: format!("decode payload hex: {e}"),
        })?;
        return Ok(Some(bytes));
    }
    if req.manifest.expected_bytes == 0 {
        return Ok(Some(Vec::new()));
    }
    Ok(None)
}

fn verify_manifest_metadata_only(
    keys: &HybridPublicKeySet,
    manifest: &TufTargetManifest,
    current_version: u64,
    last_manifest_seq: u64,
    now_unix: u64,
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
    if manifest.sha256_hex.len() != 64 || hex::decode(&manifest.sha256_hex).is_err() {
        return Err(UpdateError::DigestMismatch);
    }
    if manifest.snapshot_sha512_hex.len() != 128
        || hex::decode(&manifest.snapshot_sha512_hex).is_err()
    {
        return Err(UpdateError::SnapshotMixAndMatch);
    }
    if manifest.ed25519_sig.is_empty() {
        return Err(UpdateError::MissingEd25519Signature);
    }
    if manifest.ml_dsa_87_sig.is_empty() {
        return Err(UpdateError::MissingMlDsa87Signature);
    }
    let verifier = CryptoHybridVerifier::from_public_keys(keys)?;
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

fn error_code_for(err: &UpdateError) -> &'static str {
    match err {
        UpdateError::RollbackDetected { .. } => "ROLLBACK_DETECTED",
        UpdateError::ManifestSequenceRollback { .. } => "MANIFEST_SEQUENCE_ROLLBACK",
        UpdateError::MetadataExpired { .. } => "METADATA_EXPIRED",
        UpdateError::ExactSizeMismatch { .. } => "EXACT_SIZE_MISMATCH",
        UpdateError::DigestMismatch => "DIGEST_MISMATCH",
        UpdateError::SnapshotMixAndMatch => "SNAPSHOT_MIX_AND_MATCH",
        UpdateError::MissingEd25519Signature => "MISSING_ED25519_SIGNATURE",
        UpdateError::MissingMlDsa87Signature => "MISSING_ML_DSA_87_SIGNATURE",
        UpdateError::InvalidEd25519Signature => "INVALID_ED25519_SIGNATURE",
        UpdateError::InvalidMlDsa87Signature => "INVALID_ML_DSA_87_SIGNATURE",
        UpdateError::Io { .. } => "IO_ERROR",
    }
}

fn error_response(req: &CliRequest, code: &str, detail: String) -> CliResponse {
    CliResponse {
        ok: false,
        verifier: VERIFIER_ID.to_string(),
        verified_dual_pqc: false,
        version: req.manifest.version,
        version_label: req.manifest.version_label.clone(),
        manifest_seq: req.manifest.manifest_seq,
        staged: false,
        staged_path: String::new(),
        stage_dir: req.state_dir.clone(),
        status: "rejected".to_string(),
        error_code: code.to_string(),
        detail,
    }
}

fn execute_request(subcommand: Subcommand, req: &CliRequest) -> CliResponse {
    let (keys, manifest) = match build_keys_and_manifest(req) {
        Ok(pair) => pair,
        Err(err) => return error_response(req, error_code_for(&err), err.to_string()),
    };
    let payload_opt = match load_optional_payload(req) {
        Ok(p) => p,
        Err(err) => return error_response(req, error_code_for(&err), err.to_string()),
    };

    match subcommand {
        Subcommand::Verify => {
            let verify_res = match payload_opt {
                Some(payload) => verify_pqc_update_bundle(
                    keys,
                    manifest,
                    payload,
                    req.current_version,
                    req.last_manifest_seq,
                    req.now_unix,
                ),
                None => verify_manifest_metadata_only(
                    &keys,
                    &manifest,
                    req.current_version,
                    req.last_manifest_seq,
                    req.now_unix,
                ),
            };
            match verify_res {
                Ok(()) => CliResponse {
                    ok: true,
                    verifier: VERIFIER_ID.to_string(),
                    verified_dual_pqc: true,
                    version: req.manifest.version,
                    version_label: req.manifest.version_label.clone(),
                    manifest_seq: req.manifest.manifest_seq,
                    staged: false,
                    staged_path: String::new(),
                    stage_dir: String::new(),
                    status: "verified".to_string(),
                    error_code: String::new(),
                    detail: "ed25519 + ml-dsa-87 dual signature and tuf checks passed".to_string(),
                },
                Err(err) => error_response(req, error_code_for(&err), err.to_string()),
            }
        }
        Subcommand::Stage => {
            let state_dir = req.state_dir.trim().to_string();
            if state_dir.is_empty() {
                return error_response(
                    req,
                    "MISSING_STATE_DIR",
                    "state_dir is required for stage".to_string(),
                );
            }
            let Some(payload) = payload_opt else {
                return error_response(
                    req,
                    "MISSING_PAYLOAD",
                    "bundle payload path or payloadHex is required for stage".to_string(),
                );
            };
            match stage_verified_ota_bundle(
                state_dir.clone(),
                keys,
                manifest,
                payload,
                req.current_version,
                req.last_manifest_seq,
                req.now_unix,
            ) {
                Ok(staged_path) => CliResponse {
                    ok: true,
                    verifier: VERIFIER_ID.to_string(),
                    verified_dual_pqc: true,
                    version: req.manifest.version,
                    version_label: req.manifest.version_label.clone(),
                    manifest_seq: req.manifest.manifest_seq,
                    staged: true,
                    staged_path,
                    stage_dir: state_dir,
                    status: "staged".to_string(),
                    error_code: String::new(),
                    detail: "verified dual-pqc bundle staged atomically".to_string(),
                },
                Err(err) => error_response(req, error_code_for(&err), err.to_string()),
            }
        }
        Subcommand::SignManifest => error_response(
            req,
            "INVALID_ARGS",
            "sign-manifest must run through run_sign_manifest".to_string(),
        ),
    }
}

fn signer_from_stdin(mut source: impl Read) -> Result<HybridReleaseSigner, String> {
    let mut ed_seed = [0u8; 32];
    let mut ml_seed = [0u8; 32];
    let mut extra = [0u8; 1];
    let len = source
        .read_exact(&mut ed_seed)
        .and_then(|_| source.read_exact(&mut ml_seed))
        .and_then(|_| source.read(&mut extra));
    if !matches!(len, Ok(0)) {
        return Err("expected exactly 32 raw Ed25519 bytes followed by 32 raw ML-DSA-87 bytes".into());
    }
    Ok(HybridReleaseSigner::from_seeds(&ed_seed, &ml_seed))
}

fn run_sign_manifest(parsed: &ParsedArgs, source: impl Read) -> Result<String, String> {
    if !parsed.seeds_stdin {
        return Err("sign-manifest requires --seeds-stdin".into());
    }
    let bundle_path = parsed
        .bundle_path
        .as_ref()
        .or(parsed.payload_path.as_ref())
        .ok_or_else(|| "sign-manifest requires --bundle <path>".to_string())?;
    let payload = fs::read(bundle_path)
        .map_err(|e| format!("read bundle {}: {e}", bundle_path.display()))?;
    let version = parsed
        .version
        .ok_or_else(|| "sign-manifest requires --version".to_string())?;
    let seq = parsed
        .seq
        .ok_or_else(|| "sign-manifest requires --seq".to_string())?;
    let now = current_unix_seconds();
    let expires_unix = parsed
        .expires_unix
        .unwrap_or(now + 30 * 24 * 3600);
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
    let cli_manifest = CliManifest {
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
        bundle_path: bundle_path.to_string_lossy().into_owned(),
    };
    let json = serde_json::to_string_pretty(&cli_manifest)
        .map_err(|e| format!("serialize manifest: {e}"))?;
    if let Some(out_path) = &parsed.out_path {
        fs::write(out_path, &json)
            .map_err(|e| format!("write manifest {}: {e}", out_path.display()))?;
    }
    Ok(json)
}

fn run_cli(args: &[String]) -> (CliResponse, i32) {
    let parsed = match parse_cli_args(args) {
        Ok(p) => p,
        Err(msg) => {
            return (
                error_response(&CliRequest::default(), "INVALID_ARGS", msg),
                2,
            );
        }
    };
    let req = match load_request(&parsed) {
        Ok(r) => r,
        Err(msg) => {
            return (
                error_response(&CliRequest::default(), "INVALID_REQUEST", msg),
                2,
            );
        }
    };
    let resp = execute_request(parsed.subcommand, &req);
    let code = if resp.ok { 0 } else { 1 };
    (resp, code)
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("sign-manifest") {
        let exit_code = match parse_cli_args(&args).and_then(|p| run_sign_manifest(&p, io::stdin().lock())) {
            Ok(json) => {
                println!("{json}");
                0
            }
            Err(msg) => {
                eprintln!("{msg}");
                2
            }
        };
        if exit_code != 0 {
            process::exit(exit_code);
        }
        return;
    }
    let (resp, code) = run_cli(&args);
    match serde_json::to_string(&resp) {
        Ok(json) => println!("{json}"),
        Err(err) => {
            eprintln!("serialize response failed: {err}");
            process::exit(1);
        }
    }
    if code != 0 {
        process::exit(code);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pqc_updater::HybridReleaseSigner;

    fn make_signed_fixture(
        signer: &HybridReleaseSigner,
        version: u64,
        seq: u64,
        payload: &[u8],
        payload_path: &str,
    ) -> CliRequest {
        let pub_keys = signer.public_keys();
        let manifest = signer
            .sign_manifest(version, seq, 2_000_000_000, payload)
            .expect("sign manifest");
        CliRequest {
            manifest: CliManifest {
                version: manifest.version,
                version_label: format!("0.{version}.0"),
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
                bundle_path: payload_path.to_string(),
            },
            payload_path: payload_path.to_string(),
            payload_hex: String::new(),
            current_version: version - 1,
            last_manifest_seq: seq - 1,
            now_unix: 1_900_000_000,
            ed25519_pub_hex: hex::encode(&pub_keys.ed25519_pk),
            ml_dsa_87_pub_hex: hex::encode(&pub_keys.ml_dsa_87_pk),
            ed25519_sig_hex: hex::encode(&manifest.ed25519_sig),
            ml_dsa_87_sig_hex: hex::encode(&manifest.ml_dsa_87_sig),
            state_dir: String::new(),
        }
    }

    #[test]
    fn cli_verify_and_stage_roundtrip_with_tamper_rejection() {
        let signer = HybridReleaseSigner::generate().expect("generate keys");
        let tmp = env::temp_dir().join(format!("solir-pqc-cli-test-{}", process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).expect("mkdir tmp");

        let bundle1_path = tmp.join("bundle-v2.bin");
        let payload1 = b"solir-ota-payload-v2";
        fs::write(&bundle1_path, payload1).expect("write bundle1");

        let req1 = make_signed_fixture(
            &signer,
            2,
            10,
            payload1,
            &bundle1_path.to_string_lossy(),
        );
        let req1_path = tmp.join("req1.json");
        fs::write(&req1_path, serde_json::to_vec(&req1).expect("encode req1")).expect("write req1");

        let (verify_resp, verify_code) = run_cli(&[
            "verify".to_string(),
            "--request".to_string(),
            req1_path.to_string_lossy().into_owned(),
        ]);
        assert_eq!(verify_code, 0);
        assert!(verify_resp.ok);
        assert!(verify_resp.verified_dual_pqc);
        assert_eq!(verify_resp.verifier, VERIFIER_ID);

        let manifest1_path = tmp.join("manifest1.json");
        fs::write(
            &manifest1_path,
            serde_json::to_vec(&req1.manifest).expect("encode manifest1"),
        )
        .expect("write manifest1");
        let (flag_resp, flag_code) = run_cli(&[
            "verify".to_string(),
            "--manifest".to_string(),
            manifest1_path.to_string_lossy().into_owned(),
            "--payload".to_string(),
            bundle1_path.to_string_lossy().into_owned(),
            "--current-version".to_string(),
            "1".to_string(),
            "--last-manifest-seq".to_string(),
            "9".to_string(),
            "--now-unix".to_string(),
            "1900000000".to_string(),
            "--ed25519-pub".to_string(),
            req1.ed25519_pub_hex.clone(),
            "--ml-dsa-87-pub".to_string(),
            req1.ml_dsa_87_pub_hex.clone(),
            "--ed25519-sig".to_string(),
            req1.ed25519_sig_hex.clone(),
            "--ml-dsa-87-sig".to_string(),
            req1.ml_dsa_87_sig_hex.clone(),
        ]);
        assert_eq!(flag_code, 0);
        assert!(flag_resp.ok);

        let state_dir = tmp.join("staged");
        let (stage1_resp, stage1_code) = run_cli(&[
            "stage".to_string(),
            "--request".to_string(),
            req1_path.to_string_lossy().into_owned(),
            "--state-dir".to_string(),
            state_dir.to_string_lossy().into_owned(),
        ]);
        assert_eq!(stage1_code, 0);
        assert!(stage1_resp.staged);
        assert_eq!(fs::read(&stage1_resp.staged_path).expect("read staged1"), payload1);
        assert!(state_dir.join("active_version.txt").exists());

        let bundle2_path = tmp.join("bundle-v3.bin");
        let payload2 = b"solir-ota-payload-v3";
        fs::write(&bundle2_path, payload2).expect("write bundle2");
        let req2 = make_signed_fixture(
            &signer,
            3,
            11,
            payload2,
            &bundle2_path.to_string_lossy(),
        );
        let req2_path = tmp.join("req2.json");
        fs::write(&req2_path, serde_json::to_vec(&req2).expect("encode req2")).expect("write req2");

        let (stage2_resp, stage2_code) = run_cli(&[
            "stage".to_string(),
            "--request".to_string(),
            req2_path.to_string_lossy().into_owned(),
            "--state-dir".to_string(),
            state_dir.to_string_lossy().into_owned(),
        ]);
        assert_eq!(stage2_code, 0);
        assert!(stage2_resp.staged);
        assert!(state_dir.join("previous_version.txt").exists());

        let mut tampered = req2.clone();
        let mut sig_bytes = hex::decode(&tampered.ml_dsa_87_sig_hex).expect("decode ml sig");
        sig_bytes[0] ^= 0xff;
        tampered.ml_dsa_87_sig_hex = hex::encode(sig_bytes);
        tampered.manifest.ml_dsa_87_sig_hex = tampered.ml_dsa_87_sig_hex.clone();
        let bad_req_path = tmp.join("bad_req.json");
        fs::write(
            &bad_req_path,
            serde_json::to_vec(&tampered).expect("encode bad req"),
        )
        .expect("write bad req");

        let (bad_resp, bad_code) = run_cli(&[
            "stage".to_string(),
            "--request".to_string(),
            bad_req_path.to_string_lossy().into_owned(),
            "--state-dir".to_string(),
            state_dir.to_string_lossy().into_owned(),
        ]);
        assert_eq!(bad_code, 1);
        assert!(!bad_resp.ok);
        assert!(!bad_resp.staged);
        assert_eq!(bad_resp.error_code, "INVALID_ML_DSA_87_SIGNATURE");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn signing_requires_exact_private_stdin_and_rejects_key_arguments() {
        for size in [0, 31, 32, 63, 65] {
            assert!(signer_from_stdin(&[7; 65][..size]).is_err());
        }
        let args = ["sign-manifest".into(), "--ed25519-seed-hex".into()];
        assert!(parse_cli_args(&args).is_err());
        let parsed = parse_cli_args(&args[..1]).expect("parse command");
        assert!(run_sign_manifest(&parsed, &[7; 64][..]).is_err());
    }

    #[test]
    fn cli_sign_manifest_outputs_verifiable_dual_pqc_manifest() {
        let tmp = env::temp_dir().join(format!("solir-pqc-sign-test-{}", process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).expect("mkdir tmp");
        let bundle_path = tmp.join("release.bin");
        fs::write(&bundle_path, b"solir-v1.1.0-bundle").expect("write bundle");
        let manifest_path = tmp.join("manifest.json");
        let args = vec![
            "sign-manifest".to_string(),
            "--bundle".to_string(),
            bundle_path.to_string_lossy().into_owned(),
            "--version".to_string(),
            "2".to_string(),
            "--version-label".to_string(),
            "1.1.0".to_string(),
            "--seq".to_string(),
            "5".to_string(),
            "--expires-unix".to_string(),
            (current_unix_seconds() + 86400).to_string(),
            "--seeds-stdin".to_string(),
            "--out".to_string(),
            manifest_path.to_string_lossy().into_owned(),
        ];
        let parsed = parse_cli_args(&args).expect("parse sign-manifest args");
        let signed_json = run_sign_manifest(&parsed, &[7; 64][..]).expect("sign manifest");
        assert!(signed_json.contains("\"versionLabel\": \"1.1.0\""));
        let (verify_resp, verify_code) = run_cli(&[
            "verify".to_string(),
            "--manifest".to_string(),
            manifest_path.to_string_lossy().into_owned(),
            "--payload".to_string(),
            bundle_path.to_string_lossy().into_owned(),
            "--current-version".to_string(),
            "1".to_string(),
            "--last-manifest-seq".to_string(),
            "4".to_string(),
            "--now-unix".to_string(),
            current_unix_seconds().to_string(),
        ]);
        assert_eq!(verify_code, 0, "{}", verify_resp.detail);
        assert!(verify_resp.ok);
        assert!(verify_resp.verified_dual_pqc);
        let _ = fs::remove_dir_all(&tmp);
    }
}
