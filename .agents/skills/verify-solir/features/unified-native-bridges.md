# Feature: Unified Tauri 2 Desktop Host & Single-Channel iOS `solirBridge`

## Expected Invariants
1. **Unified Desktop 21/21 Real Dispatch (`apps/desktop`)**: `apps/desktop/src-tauri/src/lib.rs` implements all 21 `NATIVE_SPEC_METHODS` (16 universal `NativeBaseModules` + 5 desktop-only `file.*` and `computerUse.*`) with explicit real dispatch branches backed by OS Keychain (`keyring`), `redb`, macOS `SolirMacGlassBacking.swift` C-ABI, `Window::add_child` multi-webview embedded browser (`browser.rs`), and `solir-speech`. The renderer binds via `apps/canvas/src/bootstrap/tauriNativeModules.ts` and `window.solirDesktopBridge` (`host: "tauri-2"`).
2. **Single-Channel iOS `WKScriptMessageHandler` (`apps/ios`)**: `apps/ios/Sources/SolirIOS/SolirIOSApp.swift` registers **exactly 1** handler named `"solirBridge"`, multiplexing `"link"`, `"native"`, and `"component"` envelopes with 16/16 truthful mobile parity (zero desktop-only methods) and zero legacy references to `solirLink`, `solirTrust`, `solirComponentBridge`, or `solirNativeBridge`.
3. **Zero Control-Plane TCP Ports**: `dist/Solir.app` serves `@solir/canvas` over `solir://app/*` and talks to `solird` strictly over a `0600` Unix socket (the only loopback TCP listener in `solird` is the ephemeral `127.0.0.1:0` sandbox egress `NetworkProxy`).

## How to Drive & Prove
1. Static parity, single-channel iOS bridge & 21-branch desktop proof:
   ```bash
   node scripts/check-native-spec.mjs
   ```
2. Build & inspect unified macOS `.app` bundle (verifies executable is named `Solir` and links against SDK >= 26.0):
   ```bash
   make build-macos
   ```
3. Optional interactive native UI drive (when modifying desktop chrome, `browser.rs`, or `window.solirDesktopBridge`):
   - Launch `open dist/Solir.app`, drive via `cua-driver`, save screenshot into `.solir-verify-evidence/<run-id>/macos-app.png`, and confirm `lsof -nP -iTCP -sTCP:LISTEN` shows 0 TCP ports for `Solir` and 0 non-loopback / control-plane ports for its child `solird`.
