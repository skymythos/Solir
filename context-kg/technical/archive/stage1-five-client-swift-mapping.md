---
type: Interface Contract
title: Stage 1 Five-Client Native Parity & Swift Slot Mapping (Superseded)
description: Historical Stage 1 specification where macOS shipped a separate apps/macos SwiftUI slot shell alongside standalone web.
tags: [stage1, macos, swiftui, parity, superseded]
status: deprecated
deprecated_reason: Separate apps/macos and apps/web shells retired during Route A unification onto Rust Tauri 2.13 (apps/desktop).
superseded_by: /technical/contracts/native-parity.md
lifecycle:
  archive:
    effective_period: "2026-12-10 to 2026-12-20"
    reason: Desktop unified onto apps/desktop (Tauri 2.13 + wry 0.58 + SolirMacGlassBacking.swift C-ABI) with 21 NativeModules methods.
    replacement: /technical/contracts/native-parity.md
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: component-parity
    resource: ../../../packages/native-spec/src/component-parity.ts
    title: Active Component Parity Registry
---

> **Effective Period**: 2026-12-10 to 2026-12-20 (`status: deprecated`). Replaced by [Unified Native Parity Contract](/technical/contracts/native-parity.md) and [Route A ADR](/technical/adr/route-a-tauri-desktop-unification.md).

# Stage 1 Five-Client Native Parity & Stave Component Registry

Stage 1 originally declared 14 device primitives across 5 surfaces (`apps/macos`, `apps/ios`, `apps/android`, `apps/desktop`, and Web) and mapped 6 Stave `NativeComponentRegistry` slots (`solir.sidebar`, `solir.toolbar`, `solir.inspector`, `solir.security-modal`, `solir.composer`, `solir.terminal`) to SwiftUI floating Liquid Glass panes on `apps/macos` via `window.solirRegisteredComponents` and `solirComponentBridge`.

UniFFI binding generation (`./scripts/generate-uniffi-bindings.sh`) carried forward into the active mobile shells.
