# Solir

**Local-first AI Agent Workbench & Multi-Platform Control Plane.**

[Knowledge Graph](context-kg/index.md) · [Architecture](context-kg/technical/architecture/solir-stave.md) · [Clef Wire & Sandbox](context-kg/technical/architecture/solir-clef.md) · [i18n Architecture](context-kg/technical/architecture/i18n-single-source.md) · [Design System](context-kg/business/domain/design-system.md) · [Code Design Standard](context-kg/technical/standards/code-design.md) · [Native Parity](context-kg/technical/contracts/native-parity.md) · [BYO Relay](deploy/byo-relay/README.md) · [Archive](context-kg/technical/archive/index.md)

Solir (`solird` daemon, `slr` Clef UDS CLI, internal architecture codename `@solir/stave`) is an open-source, local-first multi-agent workspace engineered for speed, cryptographic rigor, and native desktop and mobile ergonomics across **macOS, Windows, Linux, iOS, and Android** — with zero standalone browser Web surface and zero HTTP control-plane ports.

---

## Core Architecture (1 Core · 3 Native Client Shells · Tier 1 macOS Focus)

| Layer | Technology | Responsibility |
| --- | --- | --- |
| **Control Plane (`solird` / `slr`)** | Go `1.26+` (zero-SQLite, zero-CGO) | Sharded append-only JSONL event log, rebuildable `bbolt` derived search index, 7-day Zstd cold archival, `snapshot.json` checkpoints, Bearer + PQC device pairing, `[u8 kind][u32 len][payload]` binary event bus, async approval pause/resume, signed IM webhooks (Feishu, DingTalk, WeCom, Slack), Git-tracked `.solir/tasks.json` MCP task board, zero-intrusion agent home isolation (`INV-12`). |
| **Shared Native Core (`crates/`)** | Rust Workspace (4 shared crates + Tauri desktop crate) | `native-modules` (`redb` L2 storage, `iroh` 1.x zero-cloud P2P, real `X25519 + NIST FIPS 203 ML-KEM-1024 + AES-256-GCM` E2EE, Mozilla UniFFI exports), `pqc-updater` (TUF 4-role protection + real `Ed25519 + NIST FIPS 204 ML-DSA-87` dual signatures), `terminal-host` (4 MiB zero-loss PTY handover buffer), `fs-watcher` (zero-TCC path filter + `notify` canary probe). |
| **Client Kernel (`packages/`)** | Pure TS `@solir/stave` + React 19 | Framework-agnostic `IntentDispatcher`, modular controllers, per-instance `ObjectGraph` DI (`zustand/vanilla`), `@hey-api/openapi-ts` REST client, binary frame decoder, React 19 + React Compiler thin UI (`radix-nova` shadcn/ui + Radix primitives), Stave `NativeComponentRegistry` & bidirectional bridge, single-source `@solir/i18n`. |
| **Unified Desktop (`apps/desktop`)** | Rust Tauri `2.13` + `wry` `0.58` + macOS `SolirMacGlassBacking.swift` | Single cross-platform desktop host (macOS / Windows / Linux) statically linking `native-modules`, `pqc-updater`, `terminal-host`, `fs-watcher`, and macOS `NSGlassEffectView` C-ABI; Tauri 2 multi-webview embedded browser (`Window::add_child`) with SSRF guardrails; resident `solird` sidecar attachment; OS Keychain (`keyring`); Raw Binary IPC (`ArrayBuffer`); `solir://` custom protocol; detached tabs, mini overlay, and `solir-speech` dictation. |
| **iOS & Android (`apps/ios`, `apps/android`)** | SwiftUI + `WKWebView` / Jetpack Compose + `WebView` | Thin native shells hosting the shared React 19 + `@solir/stave` canvas via single-channel `solirBridge`, `solir://` interception, Keychain/AndroidKeyStore, FaceID/BiometricPrompt Layer 2 `INV-09` approval gates, and UniFFI `IrohClefBridge` P2P (`X25519 + ML-KEM-1024`). |

---

## Quick Start

### Prerequisites
- **Go** `1.26+`
- **Node.js** `22+` and **pnpm** `9+`
- **Rust** `1.92+` (for `crates/` and Tauri 2 desktop)
- **macOS 26+ / Xcode** (for native `Solir.app` Liquid Glass bundle)

### Build & Run

```bash
# 1. Install workspace dependencies and run all TypeScript / Ox gates
pnpm install
pnpm check:stave

# 2. Build Go control plane binaries (solird, slr)
make build

# 3. Build and launch the unified Tauri 2 macOS bundle (dist/Solir.app)
make build-macos
open dist/Solir.app

# 4. Run the unified Tauri 2 desktop client directly in dev mode
make run-tauri

# 5. Or run Vite UI dev preview (local mock host only, 0 bytes in production)
pnpm dev
```

---

## Automated Quality Gates

Solir enforces deterministic architectural invariants (`INV-01` through `INV-13`) across every language in the repository:

```bash
# Fast inner-loop verification (formatting, vet, AST guards, TS lint/types, synctest)
make check-fast

# Full polyglot release gate (Go -race/golangci-lint/govulncheck, Stave, Rust clippy/tests, Swift)
make check-gate

# Fail-closed formal verification (TLC TLA+ specs + Lean 4 proofs)
make check-formal

# TypeScript / Frontend (VoidZero Ox toolchain — zero ESLint)
pnpm check:stave
# Runs:
#   1. codegen:check    — 21 NativeModules (16 base + 5 desktop) + 6 component parity entries + 4-gate i18n/Zero-CJK check
#   2. depcruise        — Strict acyclic DAG (INV-01)
#   3. oxfmt --check    — Formatting gate
#   4. oxlint --deny-warnings — Complexity <= 10, depth <= 3, zero useEffect/switch in UI (INV-06)
#   5. tsc --noEmit     — Strict TypeScript across all packages
#   6. vitest run       — Core state machine, binary frames, Stave component slots, i18n, React.Profiler 0 re-renders
#   7. vite build       — Dev/demo single-file HTML + production embed bundle
#   8. check:prod-glass — Verifies 0 KB of dev WebGL2 liquid-glass in production embed

# Go Control Plane
go test ./...
go vet ./...
go run scripts/solir-go-guard.go        # AST gate: complexity, depth, zero CJK, zero os/exec escapes, zero silent discards

# Rust Workspace (4 shared crates + Tauri desktop crate)
cargo test --workspace
```

---

## Design System

- **Light Mode — Warm Beige + Ink Black**: `#F7F3EC` warm paper canvas, `#EFE9DF` oat-beige surfaces, `#FBF8F3` elevated cards, and `#161513` deep ink black brand accent (warm, editorial, distinct).
- **Dark Mode — Achromatic Graphite**: `#131314` neutral carbon canvas, `#1B1B1D` elevated cards, `#F2F2F3` off-white ink, and `#F4F4F5` monochrome primary accent (zero color cast, zero ambient glow smears).
- **Typography**: Pure sans-serif (`Inter`, `SF Pro`, system sans) paired with monospace `tabular-nums` (`JetBrains Mono`, `SF Mono`).
- **Material Hierarchy**: Layer 0 solid opaque canvas for reading and code, Layer 1 native macOS 26/27 Liquid Glass for floating navigation chrome (dev-only WebGL2 preview in Vite dev/demo, 0 KB in production), and Layer 2 opaque high-contrast `SecuritySurface` for `INV-09` approvals.

---

## License

Licensed under the [Apache License 2.0](LICENSE).
