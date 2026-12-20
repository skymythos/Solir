---
type: Architecture
title: Solir Architecture Blueprint (@solir/stave)
description: Describes Solir's single-core, three-native-shell architecture across Go solird/slr, shared Rust crates, @solir/stave, and zero-SQLite causal storage.
tags: [architecture, stave, solird, tauri, pqc, iroh]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: repo-readme
    resource: ../../../README.md
    title: Solir Repository Overview
  - id: stave-pkg
    resource: ../../../packages/stave/package.json
    title: "@solir/stave Package Manifest"
  - id: desktop-cargo
    resource: ../../../apps/desktop/src-tauri/Cargo.toml
    title: Unified Tauri 2 Desktop Cargo Manifest
---

# Solir Architecture Blueprint (`@solir/stave`)

## 1. Executive Summary

Solir is a single-core, three-native-shell local-first AI agent workbench (covering macOS, Windows, Linux, iOS, and Android) that combines:

- A zero-SQLite, zero-CGO **Go control plane (`solird` / `slr`)** with causal event streaming, async approval pause/resume, Bearer/PQC device pairing, and signed IM webhooks.
- A shared **Rust native primitives workspace (`crates/`)** providing pure-Rust `redb` L2 storage, `iroh` 1.x decentralized P2P networking, NIST FIPS 203 (`ML-KEM-1024`) + `X25519` hybrid E2EE, NIST FIPS 204 (`ML-DSA-87`) + `Ed25519` TUF update verification, zero-loss PTY handover, and zero-TCC filesystem watching.
- A framework-agnostic **TypeScript client kernel (`@solir/stave`)** driving a thin **React 19 + React Compiler** shared canvas.
- A unified **Rust Tauri `2.13` + `wry` `0.58` desktop shell (`apps/desktop`)** statically linking all four Rust crates plus macOS `SolirMacGlassBacking.swift` (`NSGlassEffectView` C-ABI) and `Window::add_child` multi-webview browser tabs, alongside thin **iOS (SwiftUI + `WKWebView`)** and **Android (Jetpack Compose + `WebView`)** shells.

## 2. System Topology

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ 3 Unified Native Client Shells (Zero Electron; Zero Standalone Web)        │
│  • Desktop (`apps/desktop`): Rust Tauri 2.13 + wry + Liquid Glass / Mica   │
│  • iOS (`apps/ios`): SwiftUI + WKWebView + single solirBridge + UniFFI     │
│  • Android (`apps/android`): Compose + WebView + Biometrics + Keystore     │
└───────────────────────────────────┬────────────────────────────────────────┘
                                    │ Stave NativeComponentRegistry & Bidirectional Bridge
┌───────────────────────────────────▼────────────────────────────────────────┐
│ Shared Client Core (`packages/stave` + `packages/ui-react`)                │
│  • Pure TS `IntentDispatcher` + modular controllers + `ObjectGraph` DI     │
│  • Per-instance `zustand/vanilla` store + block-level `useBlock(id)`       │
│  • `@hey-api/openapi-ts` SDK + `[u8 kind][u32 len][payload]` binary frames │
└───────────────────────────────────┬────────────────────────────────────────┘
                                    │ 0600 Unix Socket / Named Pipe Clef Binary Frames or Iroh P2P (PQC E2EE)
┌───────────────────────────────────▼────────────────────────────────────────┐
│ Go Control Plane (`solird` / `slr`)                                        │
│  • `internal/auth`       — Local Bearer token, 6-digit PQC pairing, CORS   │
│  • `internal/sessionlog` — Sharded JSONL + `bbolt` index + Zstd archive    │
│  • `internal/bus`        — Causal `{epoch, seq}` bus + binary wire frames  │
│  • `internal/supervisor` — Async Run state machine + real approval resume  │
│  • `internal/isolation`  — Ephemeral per-run agent config (`INV-12`)       │
│  • `internal/runtime`    — `agent-compat.json` monotonic capability cache  │
│  • `internal/plugins`    — Signed Feishu/Lark, Slack, and GitHub plugins   │
│  • `internal/connector`  — Preserved Cloud Connector (`REMOTE`)            │
│  • `internal/remote`     — Remote SSH Clef UDS tunnel proxy (`SSH`)        │
└────────────────────────────────────────────────────────────────────────────┘
```

## 3. Stave Native Component Registry & Execution Surfaces

1. **Unified Desktop Bridge**: `apps/desktop` exposes `window.solirDesktopBridge` (`host: "tauri-2"`, `data-solir-host="tauri-2"`) wiring native glass regions, Tauri 2 child webview browser tabs, desktop delight windows/helpers, and Clef binary frame IPC.
2. **Remote Execution Environments**: Local execution (`EXECUTION_ENVIRONMENT_LOCAL`), Cloud Connector (`EXECUTION_ENVIRONMENT_REMOTE`, preserved intact via `internal/connector`), and Remote SSH (`EXECUTION_ENVIRONMENT_SSH` proxied over `clefclient` through `sshManager`'s forwarded `localTunnelSocket`) coexist cleanly in the Work Location picker. See [Execution Environments](/business/domain/execution-environments.md).
3. **Single Source of Truth**: Native shells never carry duplicated business logic. Every action dispatches a typed `AppIntent` or Clef RPC into `@solir/stave` / `solird`.

## 4. Zero-SQLite Storage & Causal Sync

```text
~/.solir/
├── meta/auth.json                      # 0600 local owner token & paired device hashes
├── sessions/<session-id>/
│   ├── summary.json                    # Lightweight sidebar summary (instant load)
│   ├── events.0001.jsonl               # Sharded append-only causal event log
│   ├── snapshot.json                   # Periodic checkpoint for fast tail-delta hydration
│   └── attachments/<sha256>            # Content-addressed >64 KiB offloaded blobs (`solir://`)
├── archive/<session-id>/
│   └── events.0001.jsonl.zst           # Cold sessions (>7 days) compressed with pure-Go Zstd
├── index/sessions.bbolt                # Derived pure-Go bbolt KV + inverted search index (rebuildable)
└── runs/<run-id>/ephemeral/            # Per-run isolated config destroyed on exit (`INV-12`)
```

## 5. Post-Quantum Security & Decentralized Networking

- **Zero-Cloud P2P (`INV-13`)**: Local LAN mDNS and `iroh` 1.x QUIC P2P work out of the box with `RelayMode::Disabled`, or optional self-hosted [BYO-Relay](../../../deploy/byo-relay/README.md) (`RelayMode::Custom`). No official Solir cloud account or relay is ever required.
- **Hybrid PQC E2EE**: Peer-to-peer payloads use `X25519` + NIST FIPS 203 `ML-KEM-1024` + `HKDF-SHA256` + `AES-256-GCM` in `crates/native-modules`.
- **Hybrid PQC Updates (`INV-11`)**: Desktop installers and mobile Web OTA bundles require BOTH classical `Ed25519` AND post-quantum NIST FIPS 204 `ML-DSA-87` signatures alongside TUF anti-rollback, manifest sequence monotonicity, timestamp freeze protection, SHA-512 snapshot binding, and exact-byte-length enforcement in `crates/pqc-updater`.

## Related Concepts

- [Clef Wire Protocol & Sandbox](/technical/architecture/solir-clef.md)
- [Route A Tauri 2 Desktop Unification ADR](/technical/adr/route-a-tauri-desktop-unification.md)
- [Unified Native Parity Contract](/technical/contracts/native-parity.md)
- [Code Design Standard](/technical/standards/code-design.md)
