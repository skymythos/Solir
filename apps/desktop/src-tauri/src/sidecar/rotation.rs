use super::{host, Control, SolirdSidecar};
use crate::{delight, update, AppDesktopState};
use std::{
    fs,
    io::{self, Error, Write},
    sync::Arc,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

use crate::native_wait::desktop;

pub(crate) fn schedule(app: &AppHandle) {
    if !update::enabled() {
        return;
    }
    let state = app.state::<AppDesktopState>();
    let Ok(control) = state.sidecar.control.lock() else {
        return;
    };
    let Some(Control::Attached(peer)) = control.as_ref() else {
        return;
    };
    let Ok(current) = host::local_hash() else {
        eprintln!("Runtime promotion requires a signed desktop");
        return;
    };
    if peer.origin == current {
        return;
    }
    let app = app.clone();
    let mut prepared = false;
    thread::spawn(move || loop {
        desktop::next_drain_probe();
        match update::promote(&app, || try_promote(&app, &current, &mut prepared)) {
            Ok(true) => return,
            Ok(false) => continue,
            Err(error) => eprintln!("Runtime promotion: {error}"),
        }
    });
}

fn try_promote(app: &AppHandle, current: &str, prepared: &mut bool) -> io::Result<bool> {
    let state = app.state::<AppDesktopState>();
    if state
        .computer_use
        .lock()
        .map_err(|_| Error::other("computer use unavailable"))?
        .status()
        .running
    {
        return Ok(false);
    }
    if !*prepared {
        let desktop = std::env::current_exe()?.canonicalize()?;
        host::prepare_host(&desktop, current)?;
        *prepared = true;
    }
    let Some(retired) = replace(&state.sidecar, current)? else {
        return Ok(false);
    };
    for (label, view) in app.webviews() {
        if delight::trusted(&label) {
            if let Err(err) = view.eval("window.dispatchEvent(new Event('solir:runtime-ready'))") {
                eprintln!("Runtime refresh failed: {err}");
            }
        }
    }
    for hash in retired {
        if hash != current {
            if let Err(err) = remove_retired(&hash) {
                eprintln!("Runtime cleanup failed: {err}");
            }
        }
    }
    Ok(true)
}

fn replace(sidecar: &SolirdSidecar, current: &str) -> io::Result<Option<Vec<String>>> {
    let mut streams = sidecar
        .streams
        .lock()
        .map_err(|_| Error::other("stream state unavailable"))?;
    let mut slot = sidecar
        .control
        .lock()
        .map_err(|_| Error::other("control state unavailable"))?;
    let Some(Control::Attached(peer)) = slot.as_mut() else {
        return Err(Error::other("runtime detached"));
    };
    if peer.origin == current {
        return Ok(Some(Vec::new()));
    }
    let retired = peer.retired.clone();
    let endpoint = host::endpoint()?;
    if !peer.retiring {
        if !peer.exchange(serde_json::json!({"op":"runtime.drain"}))? {
            return Ok(None);
        }
        writeln!(peer.stream, "{}", host::QUIT)?;
        peer.retiring = true;
        streams.clear();
    }
    let vault = Arc::clone(&peer.vault);
    let deadline = Instant::now() + Duration::from_secs(10);
    while endpoint.try_exists()? {
        if Instant::now() >= deadline {
            return Err(Error::other("old runtime did not release its socket"));
        }
        desktop::poll_host();
    }
    let next = host::open(vault, &sidecar.device_public_key_hex, false)?;
    if next.origin != current {
        return Err(Error::other("new runtime identity mismatch"));
    }
    *slot = Some(Control::Attached(next));
    Ok(Some(retired))
}

fn remove_retired(hash: &str) -> io::Result<()> {
    let exe = host::host_binary(hash)?;
    if !exe.try_exists()? {
        return Ok(());
    }
    if exe.canonicalize()? != exe {
        return Err(Error::other("unexpected cached runtime path"));
    }
    host::verify_bundle(&exe, hash)?;
    let bundle = exe.ancestors().nth(3).ok_or(io::ErrorKind::InvalidInput)?;
    fs::remove_dir_all(bundle)
}
