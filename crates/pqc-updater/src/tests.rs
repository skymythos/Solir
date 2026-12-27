use super::*;

#[test]
fn release_seed_pair_preserves_upstream_key_fingerprints() {
    let keys = HybridReleaseSigner::from_seeds(&[0x11; 32], &[0x22; 32]).public_keys();
    assert_eq!(
        sha256_hex(&keys.ed25519_pk),
        "10ba682c8ad13513971e8b56881aab8bd702bb807796eca81932c735a94d6e6d"
    );
    assert_eq!(
        sha256_hex(&keys.ml_dsa_87_pk),
        "a25b33aee951dc15bb350ee8ea387733b27dcf45a39135976c8bf5308f375d25"
    );
}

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
    let tmp_dir = std::env::temp_dir().join(format!("solir-ota-test-{}", std::process::id()));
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
