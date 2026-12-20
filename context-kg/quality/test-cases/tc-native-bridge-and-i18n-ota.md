---
type: Test Case
title: "TC-NATIVE-003: Unified Native Bridges, i18n OTA Clocks & PQC Updater"
description: Verifies 21/21 Tauri 2 desktop dispatch, 16/16 iOS single-channel solirBridge parity, orthogonal i18n OTA clocks, and dual-PQC updater verification.
tags: [test-case, tc-native-003, tauri, ios, i18n, ota, pqc-updater, inv-10, inv-11]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: check-native-spec
    resource: ../../../scripts/check-native-spec.mjs
    title: INV-10 Anti-Hollowing Parity Guard
  - id: tauri-adapter-test
    resource: ../../../apps/canvas/src/bootstrap/tauriNativeModules.test.ts
    title: Tauri Renderer Adapter Tests
  - id: updater-test
    resource: ../../../internal/clef/updater_test.go
    title: Dual-PQC Updater Feed Tests
---

# TC-NATIVE-003: Unified Native Bridges, i18n OTA Clocks & PQC Updater

- **Goal / Requirement**: Enforce [Unified Native Parity Contract](/technical/contracts/native-parity.md), [Single-Source i18n Architecture](/technical/architecture/i18n-single-source.md), `INV-03`, `INV-10`, and `INV-11`.
- **Scope**: `apps/desktop`, `apps/ios`, `apps/android`, `apps/canvas`, `crates/pqc-updater`, `packages/i18n`.
- **Preconditions**: Workspace dependencies installed; Lean 4.37+ and TLC installed for formal verification.

## Steps & Expected Results

1. **Anti-Hollowing Bridge Parity**: Run `node scripts/check-native-spec.mjs`; confirm 21/21 real dispatch branches in `apps/desktop/src-tauri/src/lib.rs`, 21/21 `@solir/stave` consumption, 16/16 truthful mobile parity, single `"solirBridge"` handler in `apps/ios/Sources/SolirIOS/SolirIOSApp.swift`, and 6 valid `COMPONENT_PARITY_REGISTRY` entries.
2. **Renderer Adapter**: Run `tauriNativeModules.test.ts`; confirm `window.solirDesktopBridge` binds Tauri IPC cleanly without legacy Electron globals.
3. **4-Gate i18n & Zero-CJK**: Run `node scripts/check-i18n.mjs` and `node scripts/generate-i18n.mjs --check`; confirm 0 drift, 0 dead keys, 0 hardcoded UI literals, and 0 unauthorized CJK across source, specs, `context-kg/`, `.agents/`, `deploy/`, and root docs.
4. **Dual-PQC Updater Feed**: Test `Ed25519 + ML-DSA-87` remote manifest verification and 404 fallback in `internal/clef/updater_test.go` and `crates/pqc-updater`.
5. **Formal Proofs**: Run `make check-formal`; confirm TLC `SolirI18nOta.tla` and Lean 4 `SolirI18nProofs.lean` pass with 0 errors and 0 `sorry`.

## Boundary Variants

- Mobile shells must reject/omit desktop-only `file.*` and `computerUse.*` methods.
- Stale `kv.manifestSeq <= bundledSeq`, mismatched `schemaPrefixHash`, or mismatched `pkt.locale != nextLocale` overlays are rejected at L0 admission.

## Automation Mapping & Status

- **Status**: `verified` (verified in session `make check-gate`, `make check-formal`, `pnpm codegen:check`, and `doctor.sh` runs).
- **Tests**:
  - `scripts/check-native-spec.mjs`, `scripts/check-i18n.mjs`
  - `apps/canvas/src/bootstrap/tauriNativeModules.test.ts`
  - `internal/clef/updater_test.go` (`TestUpdaterCheckAndStageRealDualPQC`, `TestUpdaterCheckRemoteManifestFeedAnd404Fallback`)
  - `formal/i18n/SolirI18nOta.tla`, `formal/i18n/SolirI18nProofs.lean`
