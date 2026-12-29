use std::env;
use std::path::PathBuf;
use std::process::Command;

fn compile_macos_static_lib() {
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os != "macos" {
        return;
    }
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let swift_src = manifest_dir.join("../native/macos-glass/SolirMacGlassBacking.swift");
    println!("cargo:rerun-if-changed={}", swift_src.display());
    let browser = manifest_dir.join("../native/browser.swift");
    println!("cargo:rerun-if-changed={}", browser.display());
    let navigation = manifest_dir.join("../native/browser-navigation.swift");
    println!("cargo:rerun-if-changed={}", navigation.display());
    let find = manifest_dir.join("../native/browser-find.swift");
    println!("cargo:rerun-if-changed={}", find.display());
    let controls = [
        "browser-profile",
        "browser-destination",
        "browser-transfers",
        "browser-extensions",
        "browser-access",
    ]
    .map(|name| manifest_dir.join(format!("../native/{name}.swift")));
    for path in &controls {
        println!("cargo:rerun-if-changed={}", path.display());
    }
    let media = manifest_dir.join("../native/media.swift");
    println!("cargo:rerun-if-changed={}", media.display());
    let tray = manifest_dir.join("../native/tray.swift");
    println!("cargo:rerun-if-changed={}", tray.display());
    let window_zoom = manifest_dir.join("../native/window-zoom.swift");
    println!("cargo:rerun-if-changed={}", window_zoom.display());
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let obj_path = out_dir.join("SolirMacGlassBacking.o");
    let lib_path = out_dir.join("libsolir_macos_glass.a");

    let mut swiftc = Command::new("swiftc");
    swiftc
        .args([
            "-c",
            "-O",
            "-parse-as-library",
            "-whole-module-optimization",
            "-target",
        ])
        .arg(resolve_swift_target_triple())
        .args(["-emit-object", "-o"])
        .arg(&obj_path)
        .arg(&swift_src)
        .arg(&browser)
        .arg(&navigation)
        .arg(&find)
        .args(&controls)
        .arg(&media)
        .arg(&tray)
        .arg(&window_zoom);
    let status = swiftc
        .status()
        .expect("invoke swiftc for macOS desktop components");
    assert!(
        status.success(),
        "swiftc failed for macOS desktop components"
    );

    let ar_status = Command::new("ar")
        .args(["rcs"])
        .arg(&lib_path)
        .arg(&obj_path)
        .status()
        .expect("invoke ar for libsolir_macos_glass.a");
    assert!(ar_status.success(), "ar failed for libsolir_macos_glass.a");

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=solir_macos_glass");
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=WebKit");
    println!("cargo:rustc-link-lib=framework=ScreenCaptureKit");
    println!("cargo:rustc-link-lib=framework=ApplicationServices");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-lib=framework=QuartzCore");

    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    if let Ok(output) = Command::new("swiftc").arg("-print-target-info").output() {
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout);
            if let Some(lib_dir) = extract_swift_runtime_dir(&text) {
                println!("cargo:rustc-link-search=native={lib_dir}");
                println!("cargo:rustc-link-arg=-Wl,-rpath,{lib_dir}");
            }
        }
    }
}

fn resolve_swift_target_triple() -> String {
    let arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_else(|_| "aarch64".to_string());
    let swift_arch = if arch == "aarch64" { "arm64" } else { "x86_64" };
    let min_ver = env::var("MACOSX_DEPLOYMENT_TARGET").unwrap_or_else(|_| "26.0".to_string());
    format!("{swift_arch}-apple-macos{min_ver}")
}

fn extract_swift_runtime_dir(target_info_json: &str) -> Option<String> {
    let key = "\"runtimeLibraryPaths\"";
    let start = target_info_json.find(key)?;
    let rest = &target_info_json[start + key.len()..];
    let bracket_open = rest.find('[')?;
    let bracket_close = rest[bracket_open..].find(']')?;
    let slice = &rest[bracket_open + 1..bracket_open + bracket_close];
    for entry in slice.split(',') {
        let trimmed = entry.trim().trim_matches('"');
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    None
}

fn main() {
    compile_macos_static_lib();
    tauri_build::build();
}
