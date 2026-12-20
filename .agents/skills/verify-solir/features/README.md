# Solir Verification Feature Map

Use this map during **Drive** to verify every affected user-facing flow and security invariant against the real runtime.

| Feature | Surface(s) | Owner Files | Verification Runbook |
| :--- | :--- | :--- | :--- |
| **Capability Tiering & 2-Tier Native Trust Matrix** | Mobile, Desktop, `solird` | `packages/native-spec/src/index.ts`, `internal/clef/trust_policy.go`, `apps/canvas/src/bootstrap/tauriNativeModules.ts` | [capability-tiering.md](./capability-tiering.md) |
| **Single-Custodian OS Keychain & `stdin` Secret Stream** | Tauri 2 desktop, `solird`, `@solir/stave` | `apps/desktop/src-tauri/src/{bridge,sidecar,lib}.rs`, `cmd/solird/main.go`, `packages/stave/src/controllers/secretsController.ts` | [keychain-stdin-sync.md](./keychain-stdin-sync.md) |
| **Unified Tauri 2 Desktop Host & Single-Channel iOS `solirBridge`** | `apps/desktop` (`Solir.app`) & `apps/ios` | `apps/desktop/src-tauri/src/{lib,bridge,macos_glass,browser}.rs`, `apps/canvas/src/bootstrap/tauriNativeModules.ts`, `apps/ios/Sources/SolirIOS/SolirIOSApp.swift`, `scripts/check-native-spec.mjs` | [unified-native-bridges.md](./unified-native-bridges.md) |
| **Dual-Boundary Sandbox & Opt-In Discovery** | `solird` (`Seatbelt` / `bwrap` / Proxy) | `internal/sandbox/{policy,driver_darwin,proxy}.go`, `internal/tools/scanner.go` | [sandbox-boundary.md](./sandbox-boundary.md) |
