use std::path::PathBuf;

pub(super) fn bundled_binaries(bin_name: &str) -> Vec<PathBuf> {
    let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(PathBuf::from))
    else {
        return Vec::new();
    };
    vec![
        dir.join(bin_name),
        dir.join("../Resources/bin").join(bin_name),
        dir.join("binaries").join(bin_name),
    ]
}

pub(super) fn resolve_solird_binary() -> Result<PathBuf, String> {
    if let Ok(env_bin) = std::env::var("SOLIRD_BIN") {
        let p = PathBuf::from(env_bin);
        if p.is_absolute() && p.is_file() {
            return Ok(p);
        }
        return Err("SOLIRD_BIN must point to a local executable by absolute path".into());
    }
    let bin_name = if cfg!(windows) {
        "solird.exe"
    } else {
        "solird"
    };
    if let Some(path) = bundled_binaries(bin_name)
        .into_iter()
        .find(|path| path.is_file())
    {
        return Ok(path);
    }
    #[cfg(debug_assertions)]
    {
        let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../bin")
            .join(bin_name);
        if dev.is_file() {
            return Ok(dev);
        }
    }
    Err("solird binary not found (run `make build` or set SOLIRD_BIN)".into())
}
