use super::*;

#[test]
fn browser_url_guardrail_blocks_file_and_metadata_ips() {
    let page = Page::default();
    for raw in [
        "https://example.com",
        "http://127.0.0.1:5173/app",
        "about:blank",
    ] {
        assert!(page.allows(&Url::parse(raw).unwrap()));
    }
    for raw in [
        "file:///etc/passwd",
        "http://169.254.169.254/latest/meta-data",
        "http://metadata.google.internal./computeMetadata/v1/",
        "tauri://localhost",
        "http://tauri.localhost",
        "https://[::ffff:169.254.169.254]",
    ] {
        assert!(!page.allows(&Url::parse(raw).unwrap()));
    }
}

#[test]
fn navigation_source_is_guarded_until_explicit_user_navigation() {
    let mut page = Page::default();
    let url = "https://example.com/guide".to_string();
    page.prepare(url.clone(), Some(Actor::Agent), None).unwrap();
    assert!(!page.agent_active && page.agent_controlled());
    assert!(page.prepare("file:///invalid".into(), None, None).is_err());
    assert!(page.agent_controlled());
    page.prepare(url.clone(), None, None).unwrap();
    #[cfg(target_os = "macos")]
    {
        assert!(page.agent_controlled());
        let superseded = page.pending_document.unwrap();
        page.prepare(url.clone(), None, None).unwrap();
        page.commit_document(superseded);
        assert!(page.agent_controlled());
        page.commit_document(page.pending_document.unwrap());
    }
    assert!(!page.agent_controlled());
    page.agent_active = true;
    page.prepare(url, None, None).unwrap();
    page.agent_active = false;
    assert!(page.agent_controlled());
}

#[test]
fn agent_redirects_obey_the_same_host_rules() {
    let mut page = Page::default();
    page.prepare(
        "https://example.com".into(),
        Some(Actor::Agent),
        Some(vec!["LOCALHOST.".into()]),
    )
    .unwrap();
    assert!(page.allows(&Url::parse("http://localhost:3000").unwrap()));
    for raw in [
        "http://127.1",
        "http://[::1]",
        "http://[::ffff:127.0.0.1]",
        "http://a.internal",
        "http://10.0.0.1",
        "http://localhost.attacker.local",
    ] {
        assert!(!page.allows(&Url::parse(raw).unwrap()));
    }
}

#[test]
fn viewport_scale_is_bounded_and_optional() {
    let parse = |scale: f64| {
        serde_json::from_value::<Bounds>(
            json!({"x":0,"y":10,"width":400,"height":300,"scale":scale}),
        )
    };
    for scale in [0.0, -1.0, 1.1] {
        assert!(parse(scale).is_err());
    }
    assert_eq!(parse(0.5).unwrap().scale, Some(0.5));
    let raw = json!({"x":0,"y":10,"width":400,"height":300});
    assert_eq!(
        serde_json::to_value(serde_json::from_value::<Bounds>(raw.clone()).unwrap()).unwrap(),
        raw
    );
}

#[test]
fn stave_bounds_and_activation_are_slot_scoped() {
    let _: Request = serde_json::from_value(
        json!({"op":"openTab","tabId":"t","url":"about:blank","mode":"preview"}),
    )
    .unwrap();
    let _: Request = serde_json::from_value(json!({"op":"activateTab","tabId":"t"})).unwrap();
    let _: Request = serde_json::from_value(
        json!({"op":"setBounds","bounds":{"x":0,"y":0,"width":0,"height":0}}),
    )
    .unwrap();
    let pin: Pin =
        serde_json::from_value(json!({"selector":"#id","index":1,"comment":"private"})).unwrap();
    assert_eq!(
        serde_json::to_value(pin).unwrap(),
        json!({"selector":"#id","index":1})
    );
}
