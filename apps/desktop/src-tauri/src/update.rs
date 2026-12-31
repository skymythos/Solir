pub(crate) mod channel;
use crate::{delight, sidecar::host, AppDesktopState};
use pqc_updater::{HybridPublicKeySet, TufTargetManifest};
use serde::Deserialize;
use std::{
    io::{self, Error},
    path::PathBuf,
    process::{Command, Stdio},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

const KEYS: Option<&str> = option_env!("SOLIR_DESKTOP_UPDATE_KEYS");
const VERSION_RADIX: u64 = 1000;
const MAX_HIGHLIGHTS: usize = 20;
const MAX_HIGHLIGHT_BYTES: usize = 500;
const MAX_PACKAGE: u64 = 256 * 1024 * 1024;
const MAX_METADATA: u64 = 64 * 1024;
pub(crate) const REJOIN: &str = "--solir-resume-update";
const EXIT: i32 = 73;

#[derive(Deserialize)]
struct Keys {
    tauri: String,
    hybrid: HybridPublicKeySet,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Release {
    from: String,
    version: String,
    previous_hash: String,
    next_hash: String,
    package_bytes: u64,
    package_sha256: String,
    signature: String,
    url: tauri::Url,
    #[serde(default)]
    notes: Vec<String>,
}

pub(crate) fn enabled() -> bool {
    KEYS.is_some()
}

pub(crate) fn configure(
    builder: tauri::Builder<tauri::Wry>,
    mut context: tauri::Context<tauri::Wry>,
) -> (tauri::Builder<tauri::Wry>, tauri::Context<tauri::Wry>) {
    let Ok(keys) = keys() else {
        return (builder, context);
    };
    context.config_mut().plugins.0.insert(
        "updater".into(),
        serde_json::json!({"pubkey": keys.tauri,"requireSignedVersion":true}),
    );
    (
        builder.plugin(tauri_plugin_updater::Builder::new().build()),
        context,
    )
}

fn keys() -> io::Result<Keys> {
    Ok(serde_json::from_str(
        KEYS.ok_or(Error::other("desktop update keys unavailable"))?,
    )?)
}

fn sequence(label: &str) -> io::Result<u64> {
    let mut value = 0;
    let mut parts = label.split('.');
    for _ in 0..3 {
        let n = parts.next().and_then(|s| {
            s.parse::<u64>()
                .ok()
                .filter(|v| v.to_string() == s && *v < VERSION_RADIX)
        });
        value = value * VERSION_RADIX + n.ok_or(Error::other("invalid release version"))?;
    }
    if parts.next().is_some() {
        return Err(Error::other("unsupported release version"));
    }
    Ok(value)
}

fn verified_release(
    keys: &HybridPublicKeySet,
    manifest: TufTargetManifest,
    data: Vec<u8>,
    now: u64,
) -> io::Result<Release> {
    let release: Release = serde_json::from_slice(&data)?;
    let base = sequence(&release.from)?;
    let next = sequence(&release.version)?;
    if manifest.version != next
        || manifest.manifest_seq != next
        || release.url.scheme() != "https"
        || !release.url.username().is_empty()
        || release.url.password().is_some()
        || release.notes.len() > MAX_HIGHLIGHTS
        || release
            .notes
            .iter()
            .any(|s| s.len() > MAX_HIGHLIGHT_BYTES || s.chars().any(char::is_control))
        || release.package_sha256.len() != 64
        || hex::decode(&release.package_sha256).is_err()
        || !(1..=MAX_PACKAGE).contains(&release.package_bytes)
        || release.previous_hash == release.next_hash
        || [&release.previous_hash, &release.next_hash]
            .iter()
            .any(|hash| hash.len() != 40 || hex::decode(hash).is_err())
    {
        return Err(Error::other("invalid desktop release"));
    }
    pqc_updater::verify_pqc_update_bundle(keys.clone(), manifest, data, base, base, now)
        .map_err(Error::other)?;
    Ok(release)
}

const MAX_HOPS: usize = 16;

#[derive(Clone, serde::Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Proof {
    manifest: TufTargetManifest,
    data: String,
}

fn now() -> io::Result<u64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(Error::other)?
        .as_secs())
}

impl Proof {
    pub(crate) fn source_hash(&self) -> io::Result<String> {
        Ok(serde_json::from_str::<Release>(&self.data)?.previous_hash)
    }

    fn verify(&self, keys: &HybridPublicKeySet, at: u64) -> io::Result<Release> {
        verified_release(
            keys,
            self.manifest.clone(),
            self.data.as_bytes().to_vec(),
            at,
        )
    }
}

fn chain_origin(
    proofs: &[Proof],
    current: &str,
    keys: &HybridPublicKeySet,
    at: u64,
) -> io::Result<String> {
    if proofs.len() > MAX_HOPS {
        return Err(Error::other("runtime update chain full"));
    }
    let mut hash = current.to_owned();
    let mut version = None;
    for proof in proofs.iter().rev() {
        let edge = proof.verify(keys, at)?;
        if edge.next_hash != hash || version.is_some_and(|v: String| v != edge.version) {
            return Err(Error::other("noncontiguous runtime update"));
        }
        hash = edge.previous_hash;
        version = Some(edge.from);
    }
    Ok(hash)
}

pub(crate) fn origin(proofs: &[Proof], current: &str) -> io::Result<String> {
    if proofs.is_empty() {
        return Ok(current.to_owned());
    }
    chain_origin(proofs, current, &keys()?.hybrid, now()?)
}

#[derive(Default)]
pub(crate) struct Installer(Mutex<Phase>, Mutex<channel::Channel>);

#[derive(Default)]
enum Phase {
    #[default]
    Idle,
    Installing,
    Promoting,
    Installed(PathBuf),
    Relaunch(PathBuf),
}

fn package_update(
    app: &AppHandle,
    release: &Release,
    package: &[u8],
) -> io::Result<tauri_plugin_updater::Update> {
    if package.len() as u64 != release.package_bytes
        || pqc_updater::sha256_hex(package) != release.package_sha256
    {
        return Err(Error::other("update package mismatch"));
    }
    let updater = app
        .updater_builder()
        .endpoints(vec![release.url.clone()])
        .map_err(Error::other)?
        .build()
        .map_err(Error::other)?;
    let update = updater
        .restore_update(serde_json::json!({
            "version": release.version, "url": release.url, "signature": release.signature
        }))
        .map_err(Error::other)?
        .ok_or(Error::other("no newer release"))?;
    Ok(update)
}

fn check_source(app: &AppHandle, release: &Release) -> io::Result<PathBuf> {
    let exe = std::env::current_exe()?.canonicalize()?;
    if !exe.ends_with("Contents/MacOS/Solir")
        || release.previous_hash != host::local_hash()?
        || release.from != app.package_info().version.to_string()
    {
        return Err(Error::other("release does not match this installation"));
    }
    Ok(exe)
}

fn install(app: &AppHandle, offer: &channel::Offer) -> io::Result<PathBuf> {
    let proof = offer.proof.clone();
    let release = proof.verify(&keys()?.hybrid, now()?)?;
    let sidecar = &app.state::<AppDesktopState>().sidecar;
    host::check_successor(sidecar, &proof, &release.next_hash)?;
    let exe = check_source(app, &release)?;
    let package = offer.bytes(release.package_bytes)?;
    let update = package_update(app, &release, &package)?;
    if !delight::can_update(app) {
        return Err(Error::other("finish pending window work first"));
    }
    update.install(package).map_err(Error::other)?;
    host::verify_bundle(&exe, &release.next_hash)?;
    host::authorize_successor(sidecar, proof, &release.next_hash)?;
    Ok(exe)
}

#[tauri::command]
pub(crate) async fn install_staged_update(
    webview: tauri::Webview,
    version: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("only the main window can install updates".into());
    }
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || request(&app, &version))
        .await
        .map_err(|e| e.to_string())?
}

fn request(app: &AppHandle, version: &str) -> Result<(), String> {
    let state = app.state::<Installer>();
    let offer = {
        let mut phase = state.0.lock().map_err(|_| "installer unavailable")?;
        if !delight::can_update(app) {
            return Err("finish pending window work first".into());
        }
        let offer = state
            .1
            .lock()
            .map_err(|_| "channel unavailable")?
            .confirmed(version)?;
        if matches!(*phase, Phase::Installed(_)) {
            drop(phase);
            app.exit(EXIT);
            return Ok(());
        }
        if !matches!(*phase, Phase::Idle) {
            return Err("desktop is busy".into());
        }
        *phase = Phase::Installing;
        offer
    };
    channel::notify(app);
    let result = install(app, &offer);
    let mut phase = state.0.lock().map_err(|_| "installer unavailable")?;
    match result {
        Ok(path) => *phase = Phase::Installed(path),
        Err(err) => {
            *phase = Phase::Idle;
            drop(phase);
            channel::notify(app);
            return Err(err.to_string());
        }
    }
    drop(phase);
    app.exit(EXIT);
    Ok(())
}

pub(crate) fn promote(
    app: &AppHandle,
    operation: impl FnOnce() -> io::Result<bool>,
) -> io::Result<bool> {
    let state = app.state::<Installer>();
    {
        let mut phase = state
            .0
            .lock()
            .map_err(|_| Error::other("installer unavailable"))?;
        if !matches!(*phase, Phase::Idle) || !delight::can_update(app) {
            return Ok(false);
        }
        *phase = Phase::Promoting;
    }
    let result = operation();
    *state
        .0
        .lock()
        .map_err(|_| Error::other("installer unavailable"))? = Phase::Idle;
    result
}

pub(crate) enum ExitAction {
    Ordinary,
    Wait,
    Replace,
}

pub(crate) fn exit_action(app: &AppHandle, code: Option<i32>) -> ExitAction {
    let state = app.state::<Installer>();
    let Ok(mut phase) = state.0.lock() else {
        return ExitAction::Wait;
    };
    match &*phase {
        Phase::Idle => ExitAction::Ordinary,
        Phase::Installed(path) if code == Some(EXIT) && delight::can_update(app) => {
            *phase = Phase::Relaunch(path.clone());
            ExitAction::Replace
        }
        Phase::Installed(_) if code != Some(EXIT) => ExitAction::Ordinary,
        _ => ExitAction::Wait,
    }
}

pub(crate) fn relaunch(app: &AppHandle) {
    let state = app.state::<Installer>();
    let Ok(mut phase) = state.0.lock() else {
        return;
    };
    if let Phase::Relaunch(path) = std::mem::take(&mut *phase) {
        if let Err(err) = Command::new(path)
            .arg(REJOIN)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            eprintln!("Cannot relaunch Solir: {err}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pqc_updater::HybridReleaseSigner;

    #[test]
    fn staged_release_binds_both_identities_and_package() {
        let signer = HybridReleaseSigner::generate().unwrap();
        let keys = signer.public_keys();
        let mut spec = serde_json::json!({
            "from": "0.1.1", "version": "0.1.2", "packageBytes": 32, "packageSha256": "01".repeat(32),
            "previousHash": "aa".repeat(20), "nextHash": "bb".repeat(20), "signature": "signed",
            "url": "https://example.invalid/Solir.app.tar.gz"
        });
        let data = serde_json::to_vec(&spec).unwrap();
        let proof = signer.sign_manifest(1002, 1002, 10, &data).unwrap();
        assert!(verified_release(&keys, proof.clone(), data.clone(), 9).is_ok());
        assert!(verified_release(&keys, proof.clone(), data.clone(), 10).is_err());
        for field in ["previousHash", "nextHash", "packageSha256"] {
            let mut other = spec.clone();
            other[field] = "0".repeat(other[field].as_str().unwrap().len()).into();
            assert!(
                verified_release(&keys, proof.clone(), serde_json::to_vec(&other).unwrap(), 9)
                    .is_err()
            );
        }
        spec["from"] = "0.1.3".into();
        let rollback = serde_json::to_vec(&spec).unwrap();
        let proof = signer.sign_manifest(1002, 1002, 10, &rollback).unwrap();
        assert!(verified_release(&keys, proof, rollback, 9).is_err());
    }

    #[test]
    fn handoff_requires_every_signed_link_in_order() {
        let signer = HybridReleaseSigner::generate().unwrap();
        let keys = signer.public_keys();
        let a = "aa".repeat(20);
        let b = "bb".repeat(20);
        let c = "cc".repeat(20);
        let sign = |from: &str, to: &str, old: &str, new: &str| {
            let data = serde_json::json!({
                "from":from,"version":to,"previousHash":old,"nextHash":new,
                "signature":"signed","packageBytes":32,"packageSha256":"01".repeat(32),
                "url":"https://example.invalid/Solir.app.tar.gz"
            })
            .to_string();
            let n = sequence(to).unwrap();
            Proof {
                manifest: signer.sign_manifest(n, n, 30, data.as_bytes()).unwrap(),
                data,
            }
        };
        let first = sign("0.1.1", "0.1.2", &a, &b);
        let second = sign("0.1.2", "0.1.3", &b, &c);
        let path = [first.clone(), second.clone()];
        assert_eq!(chain_origin(&path, &c, &keys, 5).unwrap(), a);
        assert!(chain_origin(&path, &c, &keys, 30).is_err());
        assert!(chain_origin(&path, &b, &keys, 5).is_err());
        assert!(chain_origin(&[second.clone(), first.clone()], &b, &keys, 5).is_err());
        assert!(chain_origin(
            &[first.clone(), sign("0.1.1", "0.1.3", &b, &c)],
            &c,
            &keys,
            5
        )
        .is_err());
        assert!(chain_origin(
            &[first.clone(), sign("0.1.2", "0.1.3", &a, &c)],
            &c,
            &keys,
            5
        )
        .is_err());
        let mut corrupt = first;
        corrupt.manifest.ed25519_sig[0] ^= 1;
        assert!(chain_origin(&[corrupt, second], &c, &keys, 5).is_err());
    }

    #[test]
    fn reject_ambiguous_release_sequences() {
        assert_eq!(sequence("1.0.1").unwrap(), 1_000_001);
        for v in ["0.1.1000", "0.01.2", "0.1", "0.1.0.0", "0.1.2-rc", "0.-1.0"] {
            assert!(sequence(v).is_err());
        }
    }
}
