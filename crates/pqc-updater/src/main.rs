mod args;
mod signing;
use args::{parse_cli_args, ParsedArgs, Subcommand};
use signing::run_sign_manifest;

use std::env;
use std::fs;
use std::io;
use std::process;
use std::time::{SystemTime, UNIX_EPOCH};

use pqc_updater::{
    stage_verified_ota_bundle, verify_manifest_metadata_only, verify_pqc_update_bundle,
    HybridPublicKeySet, TufTargetManifest, UpdateError,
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
        serde_json::from_str::<CliRequest>(&raw).map_err(|e| format!("parse request json: {e}"))?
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

fn build_keys_and_manifest(
    req: &CliRequest,
) -> Result<(HybridPublicKeySet, TufTargetManifest), UpdateError> {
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

fn verified_response(req: &CliRequest) -> CliResponse {
    CliResponse {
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
                Ok(()) => verified_response(req),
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
                    staged: true,
                    staged_path,
                    stage_dir: state_dir,
                    status: "staged".to_string(),
                    detail: "verified dual-pqc bundle staged atomically".to_string(),
                    ..verified_response(req)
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
        let exit_code =
            match parse_cli_args(&args).and_then(|p| run_sign_manifest(&p, io::stdin().lock())) {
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
mod cli_tests;
