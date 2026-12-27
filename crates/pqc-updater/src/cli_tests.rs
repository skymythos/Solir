use super::signing::signer_from_stdin;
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
    let signed = CliManifest::signed(
        manifest,
        &pub_keys,
        format!("0.{version}.0"),
        payload_path.to_string(),
    );
    CliRequest {
        payload_path: payload_path.to_string(),
        payload_hex: String::new(),
        current_version: version - 1,
        last_manifest_seq: seq - 1,
        now_unix: 1_900_000_000,
        ed25519_pub_hex: hex::encode(&pub_keys.ed25519_pk),
        ml_dsa_87_pub_hex: hex::encode(&pub_keys.ml_dsa_87_pk),
        ed25519_sig_hex: signed.ed25519_sig_hex.clone(),
        ml_dsa_87_sig_hex: signed.ml_dsa_87_sig_hex.clone(),
        state_dir: String::new(),
        manifest: signed,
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

    let req1 = make_signed_fixture(&signer, 2, 10, payload1, &bundle1_path.to_string_lossy());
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
    assert_eq!(
        fs::read(&stage1_resp.staged_path).expect("read staged1"),
        payload1
    );
    assert!(state_dir.join("active_version.txt").exists());

    let bundle2_path = tmp.join("bundle-v3.bin");
    let payload2 = b"solir-ota-payload-v3";
    fs::write(&bundle2_path, payload2).expect("write bundle2");
    let req2 = make_signed_fixture(&signer, 3, 11, payload2, &bundle2_path.to_string_lossy());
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

#[test]
fn metadata_checks_preserve_rejection_order_and_cannot_stage_without_payload() {
    let signer = HybridReleaseSigner::generate().unwrap();
    let mut req = make_signed_fixture(&signer, 2, 10, b"bundle", "");
    assert!(execute_request(Subcommand::Verify, &req).verified_dual_pqc);
    req.state_dir = "unused".into();
    assert_eq!(
        execute_request(Subcommand::Stage, &req).error_code,
        "MISSING_PAYLOAD"
    );
    req.current_version = 2;
    req.last_manifest_seq = 10;
    req.now_unix = req.manifest.expires_unix;
    req.manifest.sha256_hex.clear();
    assert_eq!(
        execute_request(Subcommand::Verify, &req).error_code,
        "ROLLBACK_DETECTED"
    );
    req.current_version = 1;
    assert_eq!(
        execute_request(Subcommand::Verify, &req).error_code,
        "MANIFEST_SEQUENCE_ROLLBACK"
    );
    req.last_manifest_seq = 9;
    assert_eq!(
        execute_request(Subcommand::Verify, &req).error_code,
        "METADATA_EXPIRED"
    );
    req.now_unix -= 1;
    assert_eq!(
        execute_request(Subcommand::Verify, &req).error_code,
        "DIGEST_MISMATCH"
    );
}
