use super::{AppDesktopState, SUPPORTED_NATIVE_METHODS};
use pqc_updater::{verify_pqc_update_bundle, HybridPublicKeySet, TufTargetManifest};
use serde::{Deserialize, Serialize};
use specta::Type;
#[cfg(target_os = "macos")]
use tauri::window::EffectState;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use tauri::window::{Effect, EffectsBuilder};

#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfoResponse {
    pub solird_url: String,
    pub target_os: String,
    pub transport: String,
    pub pqc_handshake: String,
    pub pqc_updater: String,
    pub supports_vibrancy: bool,
    pub supports_system_keychain: bool,
    pub supported_methods: Vec<String>,
}

#[derive(Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PqcUpdateVerifyRequest {
    pub ed25519_pk: Vec<u8>,
    pub ml_dsa_87_pk: Vec<u8>,
    #[specta(type = f64)]
    pub version: u64,
    #[specta(type = f64)]
    pub manifest_seq: u64,
    #[specta(type = f64)]
    pub expires_unix: u64,
    #[specta(type = f64)]
    pub expected_bytes: u64,
    pub sha256_hex: String,
    pub snapshot_sha512_hex: String,
    pub ed25519_sig: Vec<u8>,
    pub ml_dsa_87_sig: Vec<u8>,
    pub payload: Vec<u8>,
    #[specta(type = f64)]
    pub current_version: u64,
    #[specta(type = f64)]
    pub last_manifest_seq: u64,
    #[specta(type = f64)]
    pub now_unix: u64,
}

#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PqcUpdateVerifyResult {
    pub verified: bool,
    pub algorithm: String,
    pub error: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub(super) fn get_desktop_runtime_info(
    state: tauri::State<'_, AppDesktopState>,
) -> RuntimeInfoResponse {
    let target_os = if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    };
    RuntimeInfoResponse {
        solird_url: state.sidecar.socket_path.clone(),
        target_os: target_os.to_string(),
        transport: "unix-socket / iroh-pqc".to_string(),
        pqc_handshake: "X25519+ML-KEM-1024".to_string(),
        pqc_updater: "TUF+Ed25519+ML-DSA-87".to_string(),
        supports_vibrancy: cfg!(any(target_os = "macos", target_os = "windows")),
        supports_system_keychain: true,
        supported_methods: SUPPORTED_NATIVE_METHODS
            .iter()
            .map(|s| (*s).to_string())
            .collect(),
    }
}

#[tauri::command]
#[specta::specta]
pub(super) fn verify_pqc_update(req: PqcUpdateVerifyRequest) -> PqcUpdateVerifyResult {
    let keys = HybridPublicKeySet {
        ed25519_pk: req.ed25519_pk,
        ml_dsa_87_pk: req.ml_dsa_87_pk,
    };
    let manifest = TufTargetManifest {
        version: req.version,
        manifest_seq: req.manifest_seq,
        expires_unix: req.expires_unix,
        expected_bytes: req.expected_bytes,
        sha256_hex: req.sha256_hex,
        snapshot_sha512_hex: req.snapshot_sha512_hex,
        ed25519_sig: req.ed25519_sig,
        ml_dsa_87_sig: req.ml_dsa_87_sig,
    };
    match verify_pqc_update_bundle(
        keys,
        manifest,
        req.payload,
        req.current_version,
        req.last_manifest_seq,
        req.now_unix,
    ) {
        Ok(()) => PqcUpdateVerifyResult {
            verified: true,
            algorithm: "TUF+Ed25519+ML-DSA-87".to_string(),
            error: None,
        },
        Err(err) => PqcUpdateVerifyResult {
            verified: false,
            algorithm: "TUF+Ed25519+ML-DSA-87".to_string(),
            error: Some(err.to_string()),
        },
    }
}

#[tauri::command]
#[specta::specta]
pub(super) fn set_window_vibrancy(window: tauri::Window, enabled: bool) -> Result<bool, String> {
    if !enabled {
        window.set_effects(None).map_err(|e| e.to_string())?;
        return Ok(false);
    }
    #[cfg(target_os = "macos")]
    {
        let effects = EffectsBuilder::new()
            .effect(Effect::UnderWindowBackground)
            .state(EffectState::Active)
            .radius(14.0)
            .build();
        window
            .set_effects(Some(effects))
            .map_err(|e| e.to_string())?;
        Ok(true)
    }
    #[cfg(target_os = "windows")]
    {
        let effects = EffectsBuilder::new().effect(Effect::Mica).build();
        window
            .set_effects(Some(effects))
            .map_err(|e| e.to_string())?;
        Ok(true)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = window;
        Ok(false)
    }
}

#[tauri::command]
#[specta::specta]
pub(super) fn get_p2p_pairing_ticket_json(
    state: tauri::State<'_, AppDesktopState>,
) -> Result<String, String> {
    let guard = state.lock_runtime()?;
    let ticket = guard
        .pairing_ticket()
        .ok_or_else(|| "native-modules core unavailable".to_string())?;
    serde_json::to_string(&ticket).map_err(|e| e.to_string())
}

pub fn build_specta_builder() -> tauri_specta::Builder<tauri::Wry> {
    tauri_specta::Builder::<tauri::Wry>::new().commands(tauri_specta::collect_commands![
        get_desktop_runtime_info,
        verify_pqc_update,
        set_window_vibrancy,
        get_p2p_pairing_ticket_json,
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use pqc_updater::HybridReleaseSigner;

    #[test]
    fn specta_exports_typed_tauri_bindings_to_typescript() {
        let builder = build_specta_builder();
        let out_path =
            std::env::temp_dir().join(format!("solir-tauri-specta-{}.ts", std::process::id()));
        builder
            .export(specta_typescript::Typescript::default(), &out_path)
            .expect("export tauri-specta typescript bindings");
        let generated = std::fs::read_to_string(&out_path).expect("read generated ts");
        assert!(generated.contains("getDesktopRuntimeInfo"));
        assert!(generated.contains("verifyPqcUpdate"));
        assert!(generated.contains("setWindowVibrancy"));
        assert!(generated.contains("getP2pPairingTicketJson"));
        let _ = std::fs::remove_file(&out_path);
    }

    #[test]
    fn tauri_pqc_update_command_verifies_real_dual_signatures() {
        let signer = HybridReleaseSigner::generate().unwrap();
        let keys = signer.public_keys();
        let payload = b"solir-desktop-v1.0.1".to_vec();
        let manifest = signer.sign_manifest(2, 5, 2_000_000_000, &payload).unwrap();

        let res = verify_pqc_update(PqcUpdateVerifyRequest {
            ed25519_pk: keys.ed25519_pk,
            ml_dsa_87_pk: keys.ml_dsa_87_pk,
            version: manifest.version,
            manifest_seq: manifest.manifest_seq,
            expires_unix: manifest.expires_unix,
            expected_bytes: manifest.expected_bytes,
            sha256_hex: manifest.sha256_hex,
            snapshot_sha512_hex: manifest.snapshot_sha512_hex,
            ed25519_sig: manifest.ed25519_sig,
            ml_dsa_87_sig: manifest.ml_dsa_87_sig,
            payload,
            current_version: 1,
            last_manifest_seq: 4,
            now_unix: 1_900_000_000,
        });
        assert!(
            res.verified,
            "expected valid PQC update, got {:?}",
            res.error
        );
    }
}
