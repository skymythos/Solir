use super::{
    check_source, enabled, host, keys, now, package_update, Installer, Phase, Proof, Release,
    MAX_METADATA,
};
use crate::native_wait::desktop::{self, Download};
use reqwest::{Client, StatusCode, Url};
use std::{
    fs::File,
    io::{self, Error, Write},
    os::unix::fs::FileExt,
    sync::Arc,
};
use tauri::{AppHandle, Manager};

const BASE: Option<&str> = option_env!("SOLIR_DESKTOP_UPDATE_CHANNEL");
const ROOT: Option<&str> = option_env!("SOLIR_DESKTOP_UPDATE_CA");
const MAX_REDIRECTS: usize = 5;

pub(super) struct Offer {
    pub(super) proof: Proof,
    release: Release,
    package: File,
}

impl Offer {
    pub(super) fn bytes(&self, size: u64) -> io::Result<Vec<u8>> {
        let mut bytes = vec![0; size as usize];
        self.package.read_exact_at(&mut bytes, 0)?;
        Ok(bytes)
    }
}

#[derive(Default)]
pub(super) enum Channel {
    #[default]
    Idle,
    Checking,
    Downloading(String),
    Ready(Arc<Offer>),
    Failed,
}

#[derive(serde::Serialize)]
pub(crate) struct Status {
    state: &'static str,
    version: String,
    notes: Vec<String>,
}

impl Channel {
    fn begin(&mut self, retry: bool, at: u64) -> bool {
        match self {
            Self::Idle if !retry => (),
            Self::Failed => (),
            Self::Ready(offer) if offer.proof.manifest.expires_unix <= at => (),
            _ => return false,
        }
        *self = Self::Checking;
        true
    }

    pub(super) fn confirmed(&self, version: &str) -> Result<Arc<Offer>, String> {
        match self {
            Self::Ready(offer) if offer.release.version == version => Ok(Arc::clone(offer)),
            _ => Err("update unavailable".into()),
        }
    }

    fn status(&self, phase: &Phase, at: u64) -> Status {
        let mut version = String::new();
        let mut notes = Vec::new();
        let state = match self {
            Self::Idle | Self::Checking => "hidden",
            Self::Failed => "error",
            Self::Downloading(v) => {
                version.clone_from(v);
                "downloading"
            }
            Self::Ready(offer) => {
                version.clone_from(&offer.release.version);
                notes.clone_from(&offer.release.notes);
                match phase {
                    Phase::Installing | Phase::Relaunch(_) => "installing",
                    Phase::Installed(_) => "ready",
                    _ if offer.proof.manifest.expires_unix <= at => "error",
                    _ => "ready",
                }
            }
        };
        Status {
            state,
            version,
            notes,
        }
    }
}

pub(super) fn notify(app: &AppHandle) {
    if let Some(view) = app.get_webview("main") {
        if let Err(err) = view.eval("window.dispatchEvent(new Event('solir:desktop-update'))") {
            eprintln!("Cannot refresh desktop update: {err}");
        }
    }
}

#[tauri::command]
pub(crate) fn desktop_update_status(webview: tauri::Webview) -> Result<Status, String> {
    if webview.label() != "main" {
        return Err("main window required".into());
    }
    let state = webview.state::<Installer>();
    let phase = state.0.lock().map_err(|_| "installer unavailable")?;
    let channel = state.1.lock().map_err(|_| "channel unavailable")?;
    Ok(channel.status(&phase, now().map_err(|e| e.to_string())?))
}

#[tauri::command]
pub(crate) fn retry_desktop_update(webview: tauri::Webview) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("main window required".into());
    }
    schedule(webview.app_handle(), true).map_err(|e| e.to_string())
}

pub(crate) fn start(app: &AppHandle) {
    if !enabled() || BASE.is_none() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            if let Err(err) = schedule(&app, false) {
                eprintln!("Desktop update check unavailable: {err}");
            }
            desktop::next_update_check().await;
        }
    });
}

fn schedule(app: &AppHandle, retry: bool) -> io::Result<()> {
    let state = app.state::<Installer>();
    let phase = state
        .0
        .lock()
        .map_err(|_| Error::other("installer unavailable"))?;
    if !matches!(*phase, Phase::Idle | Phase::Promoting)
        || !state
            .1
            .lock()
            .map_err(|_| Error::other("channel unavailable"))?
            .begin(retry, now()?)
    {
        return Ok(());
    }
    drop(phase);
    notify(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let next = match fetch(&app).await {
            Ok(Some(offer)) => Channel::Ready(Arc::new(offer)),
            Ok(None) => Channel::Idle,
            Err(err) => {
                eprintln!("Desktop update failed: {err}");
                Channel::Failed
            }
        };
        set(&app, next);
    });
    Ok(())
}

fn set(app: &AppHandle, next: Channel) {
    let state = app.state::<Installer>();
    if let Ok(mut slot) = state.1.lock() {
        *slot = next;
    }
    notify(app);
}

fn endpoint(base: &str, hash: &str) -> io::Result<Url> {
    let base = Url::parse(base).map_err(Error::other)?;
    if base.scheme() != "https"
        || !base.username().is_empty()
        || base.password().is_some()
        || base.fragment().is_some()
        || base.query().is_some()
        || !base.path().ends_with('/')
    {
        return Err(Error::other("invalid release channel"));
    }
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        _ => return Err(Error::other("unsupported architecture")),
    };
    base.join(&format!("solir-{arch}-{hash}.json"))
        .map_err(Error::other)
}

fn permitted(base: &Url, url: &Url) -> bool {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    url.origin() == base.origin()
        || (base.host_str() == Some("github.com")
            && url.host_str() == Some("release-assets.githubusercontent.com")
            && url.port().is_none())
}

fn client(base: &Url) -> io::Result<Client> {
    let origin = base.clone();
    let mut builder = desktop::update_client()
        .user_agent("Solir-Desktop-Updater")
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() >= MAX_REDIRECTS || !permitted(&origin, attempt.url()) {
                return attempt.error("untrusted update redirect");
            }
            attempt.follow()
        }));
    if let Some(ca) = ROOT {
        builder = builder
            .tls_certs_only([reqwest::Certificate::from_pem(ca.as_bytes()).map_err(Error::other)?]);
    }
    builder.build().map_err(Error::other)
}

async fn receive(mut response: reqwest::Response, limit: u64) -> io::Result<Vec<u8>> {
    if response.status() != StatusCode::OK
        || response.content_length().is_some_and(|size| size > limit)
    {
        return Err(Error::other("invalid update response"));
    }
    let mut bytes = Vec::with_capacity(response.content_length().unwrap_or(0) as usize);
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if chunk.len() > limit as usize - bytes.len() {
            return Err(Error::other("update exceeds limit"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn network_error(err: reqwest::Error) -> Error {
    Error::other(err.without_url())
}

async fn fetch(app: &AppHandle) -> io::Result<Option<Offer>> {
    let base = endpoint(
        BASE.ok_or(Error::other("channel disabled"))?,
        &host::local_hash()?,
    )?;
    let client = client(&base)?;
    let response = Download::Proof
        .request(&client, base.clone())
        .send()
        .await
        .map_err(network_error)?;
    if matches!(
        response.status(),
        StatusCode::NOT_FOUND | StatusCode::NO_CONTENT
    ) {
        return Ok(None);
    }
    let proof: Proof = serde_json::from_slice(&receive(response, MAX_METADATA).await?)?;
    let release = proof.verify(&keys()?.hybrid, now()?)?;
    check_source(app, &release)?;
    if !permitted(&base, &release.url) {
        return Err(Error::other("unexpected package origin"));
    }
    set(app, Channel::Downloading(release.version.clone()));
    let response = Download::Archive
        .request(&client, release.url.clone())
        .send()
        .await
        .map_err(network_error)?;
    let bytes = receive(response, release.package_bytes).await?;
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        package_update(&app, &release, &bytes)?
            .verify(&bytes)
            .map_err(Error::other)?;
        let mut package = tempfile::tempfile()?;
        package.write_all(&bytes)?;
        Ok(Some(Offer {
            proof,
            release,
            package,
        }))
    })
    .await
    .map_err(Error::other)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pinned_channel_only_accepts_https_and_expected_redirects() {
        for invalid in [
            "http://example.org/",
            "https://name@example.org/",
            "https://example.org/?q=1",
            "https://example.org/no-slash",
        ] {
            assert!(endpoint(invalid, "ab").is_err());
        }
        let source = endpoint(
            "https://github.com/skymythos/Solir/releases/latest/download/",
            "abcd",
        )
        .unwrap();
        assert!(source.path().ends_with("-abcd.json"));
        for valid in [
            "https://github.com/skymythos/Solir/releases/download/v1.0.0/archive",
            "https://release-assets.githubusercontent.com/file",
        ] {
            assert!(permitted(&source, &Url::parse(valid).unwrap()));
        }
        for invalid in [
            "https://elsewhere.invalid/archive",
            "http://github.com/archive",
            "https://github.com:1234/archive",
            "https://github.com@elsewhere.invalid/",
        ] {
            assert!(!permitted(&source, &Url::parse(invalid).unwrap()));
        }
    }

    #[test]
    fn one_download_at_a_time_and_no_confirmation_before_verification() {
        let mut channel = Channel::Idle;
        assert!(!channel.begin(true, 0));
        assert!(channel.begin(false, 0));
        assert!(!channel.begin(false, 0));
        assert!(channel.confirmed("0.1.2").is_err());
        channel = Channel::Downloading("0.1.2".into());
        assert!(!channel.begin(true, 0));
        assert!(channel.confirmed("0.1.2").is_err());
        channel = Channel::Failed;
        assert!(channel.begin(true, 0));
        assert!(!channel.begin(true, 0));
    }

    #[test]
    fn ready_requires_the_same_reviewed_version_and_expires() {
        let signer = pqc_updater::HybridReleaseSigner::generate().unwrap();
        let data = serde_json::json!({
            "from":"0.1.1","version":"0.1.2","packageBytes":32,"packageSha256":"01".repeat(32),
            "previousHash":"aa".repeat(20),"nextHash":"bb".repeat(20),"signature":"signed",
            "url":"https://example.invalid/Solir.app.tar.gz","notes":["First change"]
        })
        .to_string();
        let proof = Proof {
            manifest: signer
                .sign_manifest(1002, 1002, 10, data.as_bytes())
                .unwrap(),
            data,
        };
        let release = proof.verify(&signer.public_keys(), 1).unwrap();
        let mut channel = Channel::Ready(Arc::new(Offer {
            proof,
            release,
            package: tempfile::tempfile().unwrap(),
        }));
        assert!(channel.confirmed("0.1.3").is_err());
        assert!(channel.confirmed("0.1.2").is_ok());
        assert_eq!(channel.status(&Phase::Idle, 9).notes, ["First change"]);
        assert_eq!(channel.status(&Phase::Installing, 9).state, "installing");
        assert!(!channel.begin(true, 9));
        assert_eq!(channel.status(&Phase::Idle, 10).state, "error");
        assert!(channel.begin(true, 10));
    }
}
