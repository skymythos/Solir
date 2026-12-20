---
type: Interface Contract
title: Unified Native Parity & Component Registry (INV-03, INV-10)
description: Defines the 21 zero-business NativeModules methods across 3 unified native shells and the 6 verified component parity entries.
tags: [contract, native-spec, tauri, ios, android, uniffi, inv-03, inv-10]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: native-spec
    resource: ../../../packages/native-spec/src/index.ts
    title: NativeModules Single Source of Truth
  - id: component-parity
    resource: ../../../packages/native-spec/src/component-parity.ts
    title: Component Parity Registry
  - id: check-native-spec
    resource: ../../../scripts/check-native-spec.mjs
    title: INV-10 Anti-Hollowing Parity Guard
---

# Unified Native Parity & Component Registry (`INV-03`, `INV-10`)

Solir ships **3 unified native client shells** around one shared `@solir/stave` + React 19 canvas (`apps/canvas`), with zero Electron and zero standalone browser Web surface.

| Client Shell | Path | Stack | Native Surface Highlights |
| --- | --- | --- | --- |
| **Desktop** (macOS / Windows / Linux) | `apps/desktop` | Rust Tauri `2.13` + `wry` `0.58` | Statically links `crates/{native-modules,pqc-updater,terminal-host,fs-watcher}`; macOS `SolirMacGlassBacking.swift` (`NSGlassEffectView` C-ABI) + `solir-speech` dictation helper; `Window::add_child` multi-webview embedded browser with SSRF guardrails; `window.solirDesktopBridge` (`host: "tauri-2"`). |
| **iOS** | `apps/ios` | SwiftUI + `WKWebView` | Single `WKScriptMessageHandler` named `"solirBridge"`; `solir://app/*` scheme handler; Keychain + FaceID `INV-09` approval sheets; UniFFI `IrohClefBridge` (`X25519 + ML-KEM-1024`). |
| **Android** | `apps/android` | Jetpack Compose + `WebView` | `AndroidKeyStore` AES-GCM + `BiometricPrompt` `INV-09` approval sheets; UniFFI `native-modules` (`redb` ACID L2 + `iroh` 1.x P2P). |

## 1. Single-Source `NativeModules` (21 Zero-Business Methods)

Defined in `packages/native-spec/src/index.ts` and enforced across desktop and mobile shells by `scripts/check-native-spec.mjs`:

### Universal `NativeBaseModules` (16 Methods — Desktop, iOS & Android)

| Module | Methods | Desktop (`apps/desktop`) | iOS (`apps/ios`) | Android (`apps/android`) |
| --- | --- | --- | --- | --- |
| `cache` | `get`, `put`, `evict` | Raw Binary IPC + `redb` | `WKURLSchemeHandler` + UniFFI `redb` | `WebMessageCompat` + UniFFI `redb` |
| `storage` | `getString`, `setString`, `remove` | Rust `redb` L2 KV | UniFFI `redb` | UniFFI `redb` |
| `hostUI` | `setColorScheme`, `copyToClipboard`, `notify` | `window.set_theme` + tray + notifications | `UIUserInterfaceStyle` + Haptics | Compose theme + Haptics |
| `link` | `send`, `onFrame` | `0600` UDS / Named Pipe Clef frames | UniFFI `IrohClefBridge` PQC frames | UniFFI `IrohClefBridge` PQC frames |
| `secureStorage` | `hasKey`, `setSecret`, `deleteSecret` | OS Keychain (`keyring`) | Security Keychain | `AndroidKeyStore` AES-GCM |
| `trust` | `publicKey`, `authorize` | Device `Ed25519` + native confirmation | Keychain `Ed25519` + FaceID sheet | Keystore `Ed25519` + `BiometricPrompt` |

### Desktop-Only `NativeDesktopModules` (5 Methods — `apps/desktop` Only)

| Module | Methods | Responsibility |
| --- | --- | --- |
| `file` | `pickDirectory`, `openInHost` | Native directory picker and OS file manager / host reveal |
| `computerUse` | `status`, `setEnabled`, `requestPermissions` | Desktop computer-use host permission status, toggle, and OS prompt |

Mobile shells (`apps/ios`, `apps/android`) expose `desktop: {}` and are statically blocked by `scripts/check-native-spec.mjs` from declaring any desktop-only method.

## 2. Component capabilities

See [native component boundaries](../../../docs/native-components.md). The registry lives in `packages/native-spec/src/component-registry.ts`. The desktop host verifies the calling webview before routing commands. Guest pages receive marker positions through an isolated script world. Note editing, submission and approval remain in the application view.

## 3. Generating Mobile UniFFI Bindings

Run `./scripts/generate-uniffi-bindings.sh` to compile `crates/native-modules` and `crates/pqc-updater` and emit Swift (`apps/ios/Sources/SolirIOS/GeneratedUniFFI`) and Kotlin (`apps/android/app/src/main/java/ai/solir/app/uniffi`) bindings when `uniffi-bindgen` is installed.

## Related Concepts

- [Route A Tauri 2 Desktop Unification ADR](/technical/adr/route-a-tauri-desktop-unification.md)
- [Native Bridge & i18n OTA Test Case](/quality/test-cases/tc-native-bridge-and-i18n-ota.md)
- [Archived Stage 1 Five-Client Swift Mapping](/technical/archive/stage1-five-client-swift-mapping.md)
