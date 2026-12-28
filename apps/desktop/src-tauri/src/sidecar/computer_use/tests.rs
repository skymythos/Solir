use super::{ComputerUseHostStatus, ComputerUseSidecar};

fn host() -> ComputerUseHostStatus {
    ComputerUseHostStatus {
        available: true,
        running: true,
        accessibility_granted: true,
        screen_recording_granted: true,
        requires_permissions: true,
        attribution: "host".into(),
        binary_path: "fixture".into(),
        permission_mode: "standard".into(),
        error: None,
    }
}

fn fixture_socket() -> String {
    std::env::temp_dir()
        .join(format!("solir-status-{}.sock", std::process::id()))
        .to_string_lossy()
        .into_owned()
}

fn endpoint(status: ComputerUseHostStatus) -> (bool, String, String) {
    let mut driver = ComputerUseSidecar::default();
    let mut receipt = None;
    let result = driver.sync_status(
        |driver| {
            driver.socket_path = fixture_socket();
            driver.binary_path = "fixture".into();
            status
        },
        |active, socket, binary| {
            receipt = Some((active, socket.to_owned(), binary.to_owned()));
            Ok(())
        },
    );
    driver.socket_path.clear();
    result.expect("host sample");
    receipt.expect("endpoint publication")
}

#[test]
fn running_without_both_grants_withdraws_the_endpoint() {
    let off = (false, String::new(), String::new());
    let on = (true, fixture_socket(), "fixture".into());
    let mut status = host();
    status.accessibility_granted = false;
    status.screen_recording_granted = false;
    assert_eq!(endpoint(status.clone()), off);
    status.accessibility_granted = true;
    assert_eq!(endpoint(status.clone()), off);
    status.screen_recording_granted = true;
    assert_eq!(endpoint(status.clone()), on);
    status.accessibility_granted = false;
    assert_eq!(endpoint(status.clone()), off);
    status.requires_permissions = false;
    assert_eq!(endpoint(status), on);
}

#[test]
fn stopped_unavailable_or_failed_driver_cannot_publish_paths() {
    for status in [
        ComputerUseHostStatus {
            running: false,
            ..host()
        },
        ComputerUseHostStatus {
            available: false,
            ..host()
        },
        ComputerUseHostStatus {
            error: Some("failed".into()),
            ..host()
        },
    ] {
        assert_eq!(endpoint(status), (false, String::new(), String::new()));
    }
}

#[test]
fn missing_endpoint_and_failed_sync_never_announce_readiness() {
    let mut driver = ComputerUseSidecar::default();
    let status = driver
        .sync_status(
            |_| host(),
            |active, _, _| {
                assert!(!active);
                Ok(())
            },
        )
        .expect("withdrawn");
    assert!(status.error.is_some());
    let result = driver.sync_status(
        |_| host(),
        |active, socket, binary| {
            assert!(!active);
            assert!(socket.is_empty() && binary.is_empty());
            Err("pipe closed".into())
        },
    );
    assert_eq!(result.unwrap_err(), "pipe closed");
}
