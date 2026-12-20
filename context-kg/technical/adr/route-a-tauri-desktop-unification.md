---
type: Architecture Decision
title: Route A — Unified Rust Tauri 2 Desktop & Clean Control Plane
description: Records the decision to retire Electron, apps/macos, apps/web, and cmd/skybot, unify desktop on Tauri 2.13, preserve Cloud Connector, and ship solird --resident with slr.
tags: [adr, route-a, tauri, desktop, de-electron, cloud-connector, solird, slr]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: tauri-lib
    resource: ../../../apps/desktop/src-tauri/src/lib.rs
    title: Unified Tauri 2 Desktop Dispatch
  - id: tauri-browser
    resource: ../../../apps/desktop/src-tauri/src/browser.rs
    title: Tauri 2 Multi-Webview Embedded Browser
  - id: slr-cli
    resource: ../../../cmd/slr/main.go
    title: slr Clef UDS CLI
---

# ADR: Route A — Unified Rust Tauri 2 Desktop & Clean Control Plane

## Context

Prior iterations accumulated overlapping desktop and backend surfaces:

- Separate `apps/electron` (heavy Node/Chromium runtime), `apps/macos` (standalone SwiftUI shell), `apps/desktop` (Tauri skeleton), and `apps/web`.
- Retired v0.1 single-binary `cmd/skybot` alongside orphaned `internal/{im,tui,mcp,domain}` packages and unused legacy docs.
- Ambiguity around whether Cloud Connector (`internal/connector`) overlapped with Direct Remote SSH (`internal/remote`) or mobile Iroh P2P.

## Decision

Adopt **Route A**:

1. **Unify Desktop on Rust Tauri `2.13.0` + `wry` `0.58.2` (`apps/desktop`)**:
   - Delete `apps/electron`, `apps/macos`, `apps/web`, and `desktop/`.
   - Relocate macOS `SolirMacGlassBacking.swift` (`NSGlassEffectView` C-ABI static lib) and `solir-speech` dictation helper under `apps/desktop/native/`, statically linked alongside `crates/{native-modules,pqc-updater,terminal-host,fs-watcher}`.
   - Implement embedded browsing via Tauri 2 `Window::add_child` isolated child webviews (`apps/desktop/src-tauri/src/browser.rs`) with SSRF guardrails, paired with `solird`'s local Chrome CDP integration.
   - Standardize the renderer bridge on `window.solirDesktopBridge` (`host: "tauri-2"`).
2. **Retire v0.1 SkyBot & Ship Resident `solird` + `slr`**:
   - Delete `cmd/skybot/` and `internal/{im,tui,mcp,domain}/`.
   - Add `solird --resident` (`0600` `solird.sock`, `solird.token`, `solird.pid`) and rewrite `cmd/slr` over Clef UDS via `internal/clefclient/`.
3. **Preserve Cloud Connector 100%**:
   - Retain `internal/connector` (`CLEF_OP_CONNECTOR_*`, `EXECUTION_ENVIRONMENT_REMOTE`) intact for cross-product workspace integration; it does not conflict with Local Sandbox, Direct Remote SSH (`EXECUTION_ENVIRONMENT_SSH`), or Mobile Iroh P2P.
4. **Consolidate Mobile Single-Channel Bridge**:
   - Unify `apps/ios` onto single `WKScriptMessageHandler` (`"solirBridge"`) and UniFFI `IrohClefBridge` (`crates/native-modules/src/iroh_bridge.rs`).

## Trade-offs & Consequences

- **Benefits**: Eliminates Node/Electron memory overhead, removes dual desktop maintenance, enforces one wire protocol (Clef Protobuf binary frames), and achieves 21/21 real desktop dispatch + 16/16 truthful mobile parity verified by `scripts/check-native-spec.mjs`.
- **Costs / Constraints**: macOS `NSGlassEffectView` linking requires deployment target `>= 26.0` in `apps/desktop/src-tauri/build.rs`. Retired locked `native.json` keys from `apps/macos` must stay tombstoned in `RETIRED_LOCKED_NATIVE_KEYS` to preserve append-only schema indices (`INV-I18N-01`).
- **Supersedes**: [Stage 1 Five-Client Swift Mapping](/technical/archive/stage1-five-client-swift-mapping.md) and [SkyBot v0.1 Architecture](/technical/archive/skybot-v0-1-architecture.md).

## Related Concepts

- [Unified Native Parity Contract](/technical/contracts/native-parity.md)
- [Execution Environments](/business/domain/execution-environments.md)
- [Code Design Standard](/technical/standards/code-design.md)
