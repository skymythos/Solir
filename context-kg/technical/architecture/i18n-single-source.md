---
type: Architecture
title: Single-Source Internationalization (i18n) Architecture
description: Explains Solir's single-source packages/i18n catalog, compiled integer enums, redb-backed orthogonal OTA clocks, and four CI gates including Zero-CJK.
tags: [architecture, i18n, ota, codegen, zero-cjk, formal-verification]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: schema-lock
    resource: ../../../packages/i18n/native-schema.lock.json
    title: Append-Only Native i18n Schema Lock
  - id: check-i18n
    resource: ../../../scripts/check-i18n.mjs
    title: Four-Gate i18n and Zero-CJK Checker
  - id: i18n-tla
    resource: ../../../formal/i18n/SolirI18nOta.tla
    title: SolirI18nOta TLA+ Specification
---

# Solir Single-Source Internationalization (`i18n`) Architecture

## 1. Executive Summary

This blueprint defines a **single-source-of-truth internationalization architecture** for Solir across all **3 unified native client shells** (`apps/desktop` covering macOS, Windows, and Linux; `apps/ios`; and `apps/android`), the shared `@solir/canvas` bundle, and **Enterprise IM cards** (`internal/plugins/{feishulark,slack}` + `internal/clef/im_bridge.go`).

Core design decisions:

- **One Authoritative Catalog (`packages/i18n`)**: Every user-visible string lives exclusively in `packages/i18n/locales/<locale>/*.json`. Engineers never hand-edit Swift, Kotlin, Rust, or Go translation files.
- **Bundled Flat Arrays + Integer `TextKey` Enum + Runtime Hot-Swap**:
  - `pnpm codegen:i18n` compiles `packages/i18n/locales/*/native.json` into a strictly typed **integer enum (`SolirTextKey`) + bundled flat string arrays** for Rust (`apps/desktop/src-tauri`), Swift (`apps/ios`), and Kotlin (`apps/android`).
  - Even on first launch before the WebView boots, each native shell detects the OS locale and indexes straight into its compiled flat array (`table[key.rawValue]`) with zero file I/O and O(1) lookup.
  - Switching language in Settings swaps `activeTable` atomically across WebView and all native shells (including live Tauri tray menu rebuild) with 0 bytes of string payload when `revision == bundledRevision`, or atomically overlays a verified OTA `i18n.sync` array persisted through **`NativeModules.storage` (`crates/native-modules` pure-Rust `redb` ACID L2 KV)**.
- **Zero-Copy Go IM Cards**: `packages/i18n/embed.go` embeds `locales/*/im.json` directly into `solird` via `//go:embed`, so Feishu/Lark and Slack approval cards render from the exact same JSON files on disk.
- **Initial Locales & Four Automated CI Gates**: Ships with `en-US` (canonical baseline and fallback) and `zh-CN`, supporting `system | en-US | zh-CN`, enforced by four strict CI gates inside `pnpm check:stave` (including Gate 4 repository-wide Zero-CJK).

## 2. Package Structure & Dependency DAG (`INV-01`)

```text
packages/i18n/
├── embed.go                     # Go //go:embed locales/*/im.json
├── native-schema.lock.json      # Strictly append-only integer key index lock
├── locales/{en-US,zh-CN}/       # native.json, web.json, codes.json, im.json
└── src/generated/native-index.gen.ts

Generated Native Key Enums & Bundled Flat Tables (`pnpm codegen:i18n`):
├── apps/desktop/src-tauri/src/i18n_gen.rs
├── apps/ios/Sources/SolirIOS/Generated/SolirI18n.gen.swift
└── apps/android/app/src/main/java/ai/solir/app/SolirI18nGen.kt
```

## 3. Four Clean Namespaces & Unified Interpolation

| Namespace | Consumers | Compiled into Native Enum? |
| :--- | :--- | :--- |
| `native` | All 3 native shells (`apps/desktop`, `apps/ios`, `apps/android`) and React fallbacks | Yes (append-only `SolirTextKey`) |
| `web` | React 19 shared canvas, dialogs, settings, subviews | No (Web bundle only) |
| `codes` | Client rendering of structured `solird` backend error/event codes | No (Web bundle only) |
| `im` | Go `internal/plugins/{feishulark,slack}` + `internal/clef/im_bridge.go` via `embed.go` | Embedded directly in Go binary |

- **Interpolation**: Double curly braces `{{param}}` everywhere (identical across `en-US` and `zh-CN`; Gate 1 enforces exact placeholder symmetry).
- **Fallback Chain**: (1) Verified runtime `redb` KV override (only when `manifestSeq > bundledSeq`, prefix hash matches, and `pkt.locale == nextLocale`), (2) bundled flat array for `activeLocale`, (3) canonical `en-US` bundled array.

## 4. Per-Platform Integration Matrix

| Platform | Generated File | Runtime Store & Live Channel | Unified `NativeModules.storage` Backend (`INV-03`) |
| :--- | :--- | :--- | :--- |
| **Unified Desktop (`apps/desktop`, Tauri 2)** | `i18n_gen.rs` | `Mutex<NativeI18nStore>` via `invoke("sync_native_i18n")` | Direct Rust static link -> `crates/native-modules` `redb` ACID L2 |
| **iOS (`apps/ios`)** | `SolirI18n.gen.swift` | `@Observable SolirIOSI18nStore` via single-channel `solirBridge` | UniFFI -> `crates/native-modules` `redb` ACID L2 |
| **Android (`apps/android`)** | `SolirI18nGen.kt` | Compose `SolirAndroidI18nStore` via `solirBridge` | UniFFI -> `crates/native-modules` `redb` ACID L2 |
| **Native Canvas (`apps/canvas`)** | `native-index.gen.ts` | Per-`ObjectGraph` `i18next` (`<I18nextProvider>`) | Native WebView `StorageModule` + host sync |

All 3 native shells share the same two `solir_kv` keys in `redb`: `solir.i18n.preference` and `solir.i18n.ota_overlay`.

## 5. Four Automated CI Gates (`scripts/check-i18n.mjs`)

1. **Gate 1 — Completeness, Placeholder Symmetry & Codegen Freshness**: Exact key parity and `{{param}}` match across `en-US` and `zh-CN`, plus in-memory `generate-i18n.mjs --check`.
2. **Gate 2 — Multi-Surface Key Parity & Dead-Key Check**: Scans `apps/desktop`, `apps/ios`, `apps/android`, and `internal/{plugins,clef}` (`i18n.T(...)`). Retired keys from removed legacy shells remain tombstoned in `RETIRED_LOCKED_NATIVE_KEYS` to preserve append-only indices.
3. **Gate 3 — Hardcoded UI Copy Guard**: `stave/no-hardcoded-ui-copy` in `oxlint` plus Swift/Kotlin/Rust literal checks.
4. **Gate 4 — Repository-Wide Zero-CJK Guard**: Scans source code, specs, scripts, `context-kg/`, `.agents/`, `deploy/`, `runtime/pi/`, `README.md`, `AGENTS.md`, `CONTRIBUTING.md`, and `apps/desktop/README.md` so Chinese/CJK text lives exclusively inside `packages/i18n/locales/zh-CN/*.json` and generated tables.

## 6. PQC + TUF Coupling & Formal Verification

- **Append-Only Schema Lock (`packages/i18n/native-schema.lock.json`)**: Existing `SolirTextKey` indices are never renumbered or shifted.
- **Orthogonal Clocks**: `prefSeq` governs `activeLocale` (Lamport clock for user switches), while `otaEpoch` governs `activeTable` (monotonically incremented on both OTA activate and rollback). Admission requires strict `manifestSeq > bundledSeq`, matching `schemaPrefixHash`, and `pkt.locale == nextLocale`.
- **Formal Proofs (`make check-formal`)**:
  - `formal/i18n/SolirI18nOta.tla` (TLC exhaustive state check: 6 safety invariants + `Liveness_CrossSurfaceConvergence`).
  - `formal/i18n/SolirI18nProofs.lean` (Lean 4.37+ mechanized proofs: 0 errors, 0 `sorry`, 0 custom axioms).

## Related Concepts

- [Native Bridge & i18n OTA Test Case](/quality/test-cases/tc-native-bridge-and-i18n-ota.md)
- [IM and GitHub Plugins Contract](/technical/contracts/im-and-github-plugins.md)
- [Code Design Standard](/technical/standards/code-design.md)
