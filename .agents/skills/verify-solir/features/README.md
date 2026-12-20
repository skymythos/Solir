# Solir Verification Feature Map

Use this map during **Drive** to verify every affected user-facing flow and security invariant against the real runtime.

| Feature | Surface(s) | Owner Files | Verification Runbook |
| :--- | :--- | :--- | :--- |
| **Capability Tiering & 2-Tier Native Trust Matrix** | Mobile, Desktop, `solird` | `packages/native-spec/src/index.ts`, `internal/clef/trust_policy.go`, `apps/canvas/src/bootstrap/tauriNativeModules.ts` | [capability-tiering.md](./capability-tiering.md) |
| **Single-Custodian OS Keychain & `stdin` Secret Stream** | macOS, Tauri, `solird`, `@solir/stave` | `apps/desktop/src-tauri/src/bridge.rs`, `apps/desktop/src-tauri/src/sidecar.rs`, `cmd/solird/main.go`, `packages/stave/src/controllers/secretsController.ts` | [keychain-stdin-sync.md](./keychain-stdin-sync.md) |
| **Tauri desktop IPC & Zero-Port Bundle** | macOS `Solir.app` (`WKWebView` + Tauri) | `apps/desktop/src-tauri/src/lib.rs`, `apps/canvas/src/bootstrap/tauriNativeModules.ts`, `scripts/check-native-spec.mjs` | [single-bridge-macos.md](./single-bridge-macos.md) |
| **Dual-Boundary Sandbox & Opt-In Discovery** | `solird` (`Seatbelt` / `bwrap` / Proxy) | `internal/sandbox/{policy,driver_darwin,proxy}.go`, `internal/tools/scanner.go` | [sandbox-boundary.md](./sandbox-boundary.md) |
| **Window and session navigation** | Tauri, Canvas, Stave, `solird` | `packages/stave/src/state/sessionView.ts`, `apps/desktop/src-tauri/src/delight.rs`, `internal/clef/handlers_workspace.go` | [session-panels.md](./session-panels.md) |
