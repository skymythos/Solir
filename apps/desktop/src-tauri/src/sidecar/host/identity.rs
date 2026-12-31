use super::*;
use core_foundation::url::CFURL;
use core_foundation::{
    base::TCFType,
    data::CFData,
    dictionary::{CFDictionary, CFDictionaryRef},
    string::{CFString, CFStringRef},
};
use security_framework::os::macos::code_signing::{
    Flags, GuestAttributes, SecCode, SecRequirement, SecStaticCode,
};
use std::os::fd::AsRawFd;

pub(crate) fn local_hash() -> io::Result<String> {
    let code = SecCode::for_self(Flags::NONE).map_err(Error::other)?;
    extern "C" {
        static kSecCodeInfoUnique: CFStringRef;
        fn SecCodeCopySigningInformation(
            code: *const libc::c_void,
            flags: u32,
            info: *mut CFDictionaryRef,
        ) -> i32;
    }
    let mut raw = std::ptr::null();
    let status = unsafe { SecCodeCopySigningInformation(code.as_CFTypeRef(), 1 << 1, &mut raw) };
    if status != 0 || raw.is_null() {
        return Err(Error::other("missing native code identity"));
    }
    let info = unsafe { CFDictionary::<CFString, CFData>::wrap_under_create_rule(raw) };
    let hash = info
        .find(unsafe { kSecCodeInfoUnique })
        .ok_or(Error::other("missing code directory hash"))?;

    Ok(hex::encode(hash.bytes()))
}

fn requirement(hash: &str) -> io::Result<SecRequirement> {
    if hash.len() != 40 || hex::decode(hash).is_err() {
        return Err(Error::other("invalid code hash"));
    }
    format!("cdhash H\"{hash}\"").parse().map_err(Error::other)
}

pub(crate) fn verify_bundle(exe: &Path, hash: &str) -> io::Result<()> {
    let url = CFURL::from_path(exe, false).ok_or(ErrorKind::InvalidInput)?;
    let code = SecStaticCode::from_path(&url, Flags::NONE).map_err(Error::other)?;
    code.check_validity(Flags::NONE, &requirement(hash)?)
        .map_err(Error::other)
}

pub(in crate::sidecar) fn host_binary(hash: &str) -> io::Result<PathBuf> {
    if !update::enabled() {
        return std::env::current_exe()?.canonicalize();
    }
    Ok(resolve_solir_home()
        .join("run")
        .canonicalize()?
        .join(format!("host-{hash}.app/Contents/MacOS/Solir")))
}

pub(in crate::sidecar) fn prepare_host(desktop: &Path, hash: &str) -> io::Result<PathBuf> {
    if !update::enabled() {
        return Ok(desktop.to_path_buf());
    }
    if !desktop.ends_with("Contents/MacOS/Solir") {
        return Err(Error::other("updater requires a macOS bundle"));
    }
    let exe = host_binary(hash)?;
    let target = exe.ancestors().nth(3).ok_or(ErrorKind::InvalidInput)?;
    if !target.try_exists()? {
        let bundle = desktop.ancestors().nth(3).ok_or(ErrorKind::InvalidInput)?;
        let tmp = tempfile::tempdir_in(target.parent().ok_or(ErrorKind::InvalidInput)?)?;
        let staged = tmp.path().join("Solir.app");
        let status = Command::new("/bin/cp")
            .arg("-cR")
            .arg(bundle)
            .arg(&staged)
            .status()?;
        if !status.success() {
            return Err(Error::other("runtime bundle clone failed"));
        }
        verify_bundle(&staged.join("Contents/MacOS/Solir"), hash)?;
        fs::rename(staged, target)?;
    }
    if exe.canonicalize()? != exe {
        return Err(Error::other("invalid runtime bundle path"));
    }
    verify_bundle(&exe, hash)?;
    Ok(exe)
}

pub(super) fn verify_peer(stream: &UnixStream, expected: &Path, hash: &str) -> io::Result<()> {
    let mut token = [0u8; 32];
    let mut size = token.len() as libc::socklen_t;
    let status = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERTOKEN,
            token.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if status != 0 || size as usize != token.len() {
        return Err(Error::other("missing peer audit token"));
    }
    let data = CFData::from_buffer(&token);
    let mut attributes = GuestAttributes::new();
    attributes.set_audit_token(data.as_concrete_TypeRef());
    let peer =
        SecCode::copy_guest_with_attribues(None, &attributes, Flags::NONE).map_err(Error::other)?;
    let mut uid = 0;
    let mut gid = 0;
    if unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) } != 0
        || uid != unsafe { libc::geteuid() }
    {
        return Err(Error::other("runtime peer user mismatch"));
    }
    let path = |url: CFURL| {
        url.to_path()
            .ok_or(ErrorKind::PermissionDenied)?
            .canonicalize()
    };
    let reference = SecStaticCode::from_path(
        &CFURL::from_path(expected, false).ok_or(ErrorKind::InvalidInput)?,
        Flags::NONE,
    )
    .map_err(Error::other)?;
    let expected_path = path(reference.path(Flags::NONE).map_err(Error::other)?)?;
    let actual_path = path(peer.path(Flags::NONE).map_err(Error::other)?)?;
    if actual_path != expected_path {
        return Err(Error::other("runtime peer executable mismatch"));
    }
    peer.check_validity(Flags::NONE, &requirement(hash)?)
        .map_err(Error::other)
}
