use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Subcommand {
    Verify,
    Stage,
    SignManifest,
}

pub(super) struct ParsedArgs {
    pub(super) subcommand: Subcommand,
    pub(super) request_path: Option<PathBuf>,
    pub(super) manifest_path: Option<PathBuf>,
    pub(super) payload_path: Option<PathBuf>,
    pub(super) bundle_path: Option<PathBuf>,
    pub(super) out_path: Option<PathBuf>,
    pub(super) state_dir: Option<PathBuf>,
    pub(super) version: Option<u64>,
    pub(super) version_label: Option<String>,
    pub(super) seq: Option<u64>,
    pub(super) expires_unix: Option<u64>,
    pub(super) current_version: Option<u64>,
    pub(super) last_manifest_seq: Option<u64>,
    pub(super) now_unix: Option<u64>,
    pub(super) ed25519_pub: Option<String>,
    pub(super) ml_dsa_87_pub: Option<String>,
    pub(super) ed25519_sig: Option<String>,
    pub(super) ml_dsa_87_sig: Option<String>,
    pub(super) seeds_stdin: bool,
}

fn parse_version_u64(raw: &str) -> Result<u64, String> {
    let trimmed = raw.trim().trim_start_matches('v');
    if trimmed.is_empty() {
        return Err("version cannot be empty".to_string());
    }
    if let Ok(num) = trimmed.parse::<u64>() {
        return Ok(num);
    }
    let parts: Vec<&str> = trimmed.split('.').collect();
    if parts.len() != 3 {
        return Err(format!("invalid version format: {raw}"));
    }
    let major = parts[0]
        .parse::<u64>()
        .map_err(|_| format!("invalid major version: {raw}"))?;
    let minor = parts[1]
        .parse::<u64>()
        .map_err(|_| format!("invalid minor version: {raw}"))?;
    let patch = parts[2]
        .parse::<u64>()
        .map_err(|_| format!("invalid patch version: {raw}"))?;
    Ok(major * 1_000_000 + minor * 1_000 + patch)
}

fn take_flag_value(args: &[String], idx: &mut usize, flag: &str) -> Result<String, String> {
    let next = *idx + 1;
    let Some(val) = args.get(next) else {
        return Err(format!("missing value for {flag}"));
    };
    *idx = next;
    Ok(val.clone())
}

pub(super) fn parse_cli_args(args: &[String]) -> Result<ParsedArgs, String> {
    let Some(cmd) = args.first() else {
        return Err("usage: solir-pqc-updater <verify|stage|sign-manifest> [flags]".to_string());
    };
    let subcommand = match cmd.as_str() {
        "verify" => Subcommand::Verify,
        "stage" => Subcommand::Stage,
        "sign-manifest" => Subcommand::SignManifest,
        other => return Err(format!("unsupported subcommand: {other}")),
    };
    let mut parsed = ParsedArgs {
        subcommand,
        request_path: None,
        manifest_path: None,
        payload_path: None,
        bundle_path: None,
        out_path: None,
        state_dir: None,
        version: None,
        version_label: None,
        seq: None,
        expires_unix: None,
        current_version: None,
        last_manifest_seq: None,
        now_unix: None,
        ed25519_pub: None,
        ml_dsa_87_pub: None,
        ed25519_sig: None,
        ml_dsa_87_sig: None,
        seeds_stdin: false,
    };
    let mut i = 1;
    while i < args.len() {
        let flag = args[i].as_str();
        match flag {
            "--request" => {
                parsed.request_path = Some(PathBuf::from(take_flag_value(args, &mut i, flag)?));
            }
            "--manifest" => {
                parsed.manifest_path = Some(PathBuf::from(take_flag_value(args, &mut i, flag)?));
            }
            "--payload" => {
                parsed.payload_path = Some(PathBuf::from(take_flag_value(args, &mut i, flag)?));
            }
            "--bundle" => {
                parsed.bundle_path = Some(PathBuf::from(take_flag_value(args, &mut i, flag)?));
            }
            "--out" => {
                parsed.out_path = Some(PathBuf::from(take_flag_value(args, &mut i, flag)?));
            }
            "--state-dir" => {
                parsed.state_dir = Some(PathBuf::from(take_flag_value(args, &mut i, flag)?));
            }
            "--version" => {
                let raw = take_flag_value(args, &mut i, flag)?;
                parsed.version = Some(parse_version_u64(&raw)?);
            }
            "--version-label" => {
                parsed.version_label = Some(take_flag_value(args, &mut i, flag)?);
            }
            "--seq" => {
                let raw = take_flag_value(args, &mut i, flag)?;
                let seq = raw
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --seq: {raw}"))?;
                parsed.seq = Some(seq);
            }
            "--expires-unix" => {
                let raw = take_flag_value(args, &mut i, flag)?;
                let ts = raw
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --expires-unix: {raw}"))?;
                parsed.expires_unix = Some(ts);
            }
            "--current-version" => {
                let raw = take_flag_value(args, &mut i, flag)?;
                parsed.current_version = Some(parse_version_u64(&raw)?);
            }
            "--last-manifest-seq" => {
                let raw = take_flag_value(args, &mut i, flag)?;
                let seq = raw
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --last-manifest-seq: {raw}"))?;
                parsed.last_manifest_seq = Some(seq);
            }
            "--now-unix" => {
                let raw = take_flag_value(args, &mut i, flag)?;
                let ts = raw
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --now-unix: {raw}"))?;
                parsed.now_unix = Some(ts);
            }
            "--ed25519-pub" => {
                parsed.ed25519_pub = Some(take_flag_value(args, &mut i, flag)?);
            }
            "--ml-dsa-87-pub" => {
                parsed.ml_dsa_87_pub = Some(take_flag_value(args, &mut i, flag)?);
            }
            "--ed25519-sig" => {
                parsed.ed25519_sig = Some(take_flag_value(args, &mut i, flag)?);
            }
            "--ml-dsa-87-sig" => {
                parsed.ml_dsa_87_sig = Some(take_flag_value(args, &mut i, flag)?);
            }
            "--seeds-stdin" if subcommand == Subcommand::SignManifest => {
                parsed.seeds_stdin = true;
            }
            other => return Err(format!("unknown flag: {other}")),
        }
        i += 1;
    }
    Ok(parsed)
}
