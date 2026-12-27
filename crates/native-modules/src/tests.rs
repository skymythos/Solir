use super::*;

#[test]
fn inv13_direct_lan_and_byo_relay_require_no_official_cloud() {
    let lan = IrohP2PConfig::local_first("macbook-pro", None);
    assert_eq!(lan.relay_policy, RelayPolicy::DirectLanOnly);
    assert!(lan.is_zero_centralization_compliant());
    assert!(matches!(lan.to_iroh_relay_mode(), Ok(RelayMode::Disabled)));
    assert!(!lan.endpoint_id.is_empty());

    let byo =
        IrohP2PConfig::local_first("macbook-pro", Some("https://relay.example.internal".into()));
    assert_eq!(
        byo.relay_policy,
        RelayPolicy::ByoRelay("https://relay.example.internal".into())
    );
    assert!(matches!(byo.to_iroh_relay_mode(), Ok(RelayMode::Custom(_))));
    assert!(byo.is_zero_centralization_compliant());
}

#[test]
fn redb_l2_persists_handles_and_kv_across_reopen() {
    let db_path = std::env::temp_dir().join(format!("solir-redb-test-{}.redb", std::process::id()));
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
        assert_eq!(
            reopened.kv_get("theme".into()).unwrap(),
            Some("vellum".into())
        );
        assert_eq!(
            reopened
                .cache_get("solir://attachments/s1/abc".into())
                .unwrap(),
            Some(vec![9, 8, 7, 6])
        );
        assert!(reopened
            .cache_evict("solir://attachments/s1/abc".into())
            .unwrap());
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
    let db_path = std::env::temp_dir().join(format!("solir-pqc-e2ee-{}.redb", std::process::id()));
    let _ = std::fs::remove_file(&db_path);

    let receiver = SolirNativeCore::open(
        db_path.to_string_lossy().into_owned(),
        "macbook-receiver".into(),
        None,
    )
    .unwrap();
    let ticket = receiver.pairing_ticket();
    assert_eq!(ticket.pqc_public_key.x25519_pk.len(), 32);
    assert_eq!(
        ticket.pqc_public_key.ml_kem_1024_ek.len(),
        ml_kem_1024::EK_LEN
    );

    let plaintext = b"approve:deploy-prod:seq=42".to_vec();
    let aad = b"solir-session-1".to_vec();
    let env = pqc_seal_for_peer(ticket.pqc_public_key, plaintext.clone(), aad.clone()).unwrap();

    let opened = receiver.pqc_open(env.clone(), aad.clone()).unwrap();
    assert_eq!(opened, plaintext);

    // Tampered AAD must fail authentication
    assert!(receiver
        .pqc_open(env.clone(), b"wrong-session".to_vec())
        .is_err());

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
    assert_eq!(
        store.get("solir://attachments/s1/abc"),
        Some(&[1, 2, 3, 4][..])
    );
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
