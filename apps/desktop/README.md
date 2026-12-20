# Solir Unified Desktop Shell (Rust Tauri 2.13)

`apps/desktop` is the single unified desktop host across **macOS, Windows, and Linux** (zero Electron, zero separate legacy SwiftUI shell):

- **macOS (`dist/Solir.app`)**: Statically links `apps/desktop/native/macos-glass/SolirMacGlassBacking.swift` (`NSGlassEffectView` C-ABI) for native Liquid Glass chrome and packages the `solir-speech` dictation helper.
- **Windows (WebView2 + Mica) & Linux (GTK / WebKitGTK)**: Hosted by the same `apps/desktop/src-tauri/` crate with native vibrancy, system tray, and global shortcuts.
- **Shared Rust Core**: Statically links `crates/native-modules` (`redb` L2 KV + `iroh` 1.x P2P + `X25519 + ML-KEM-1024` E2EE), `crates/pqc-updater` (`TUF + Ed25519 + ML-DSA-87`), `crates/terminal-host`, and `crates/fs-watcher`.
- **Capabilities**: `Window::add_child` multi-webview embedded browser with SSRF guardrails, `window.solirDesktopBridge` (`host: "tauri-2"`), OS Keychain (`keyring`), Raw Binary IPC (`cache_get_raw`, `cache_put_raw`, `link_send_raw`), `solir://` custom protocol, resident `solird` sidecar attachment, detached tabs, mini overlay, and `tauri-specta` TypeScript bindings.

## Build & Run

```bash
# Build and sign the unified macOS bundle (dist/Solir.app)
make build-macos

# Run the unified Tauri 2 desktop shell in dev mode
make run-tauri
```
