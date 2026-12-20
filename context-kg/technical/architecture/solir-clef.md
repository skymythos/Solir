---
type: Architecture
title: Solir Clef Wire Protocol & Dual-Boundary Sandbox
description: Details the Clef binary framing, 21 native primitives, sidecar and resident daemon modes, Seatbelt/bubblewrap sandbox, and formal verification specs.
tags: [architecture, clef, protobuf, sandbox, trust, formal-verification]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: solird-main
    resource: ../../../cmd/solird/main.go
    title: solird Daemon Entry Point
  - id: slr-main
    resource: ../../../cmd/slr/main.go
    title: slr Clef UDS CLI Entry Point
  - id: clef-sync-tla
    resource: ../../../formal/clef/ClefSync.tla
    title: ClefSync TLA+ Formal Specification
---

# Solir `Stave` x `Clef` Architecture Blueprint

## 1. Overview

Solir unifies its 3 native client shells — unified Rust Tauri `2.13` desktop (`apps/desktop` across macOS, Windows, and Linux), iOS (`apps/ios`), and Android (`apps/android`) — around two complementary layers, with **zero Electron**, **zero standalone browser Web surface**, and **zero HTTP/WS control-plane ports**:

- **`Stave` (`@solir/stave`)**: The shared, framework-agnostic TypeScript client kernel that owns all UI state, intents (`INV-04`), atomic block projections (`INV-07`), and offline handle caches (`INV-08`).
- **`Clef` (`proto/solir/clef/v1/*.proto` + `internal/clef`)**: The single Protobuf wire protocol, local gateway, cryptographic trust boundary (`INV-09`), and OS-native sandbox control plane (`INV-12`).

All legacy split HTTP/SSE routes have been removed in favor of one full-duplex binary wire format (`[u8 kind][u32 big-endian len][payload]`).

## 2. Native Device Primitives (`@solir/native-spec`, 21 Zero-Business Methods)

Native shells implement zero domain RPCs (`INV-03`). All 3 native shells expose the 16 mandatory `NativeBaseModules` (`cache`, `storage`, `hostUI`, `link`, `secureStorage`, `trust`), and the unified desktop host (`apps/desktop`) adds 5 desktop-only primitives (`file` and `computerUse`, 21 total), verified by `scripts/check-native-spec.mjs` (see [Native Parity Contract](/technical/contracts/native-parity.md)):

| Module | Methods | Responsibility |
| :--- | :--- | :--- |
| `cache` | `get`, `put`, `evict` | `redb` ACID L2 offline blob cache (`INV-08`) |
| `storage` | `getString`, `setString`, `remove` | Local preferences & locale persistence |
| `file` | `pickDirectory`, `openInHost` | OS file pickers & host reveal (desktop-only) |
| `computerUse` | `status`, `setEnabled`, `requestPermissions` | Desktop computer-use host permissions & lifecycle (desktop-only) |
| `secureStorage` | `hasKey`, `setSecret`, `deleteSecret` | OS Keychain / Credential Manager / Keystore |
| `hostUI` | `setColorScheme`, `copyToClipboard`, `notify` | Native theme, clipboard, OS notifications |
| `link` | `send`, `onFrame` | Opaque binary frame relay (0600 Unix socket / Named Pipe / Iroh PQC) |
| `trust` | `publicKey`, `authorize` | Hardware/Keychain `Ed25519` signing + Layer 2 sheet / TouchID / FaceID |

## 3. Clef Binary Wire Protocol

Every frame uses a 5-byte big-endian header `[u8 kind][u32 len][payload]` (max 16 MiB):

| Kind | Hex | Encoding | Purpose |
| :--- | :---: | :--- | :--- |
| `HEARTBEAT` | `0x05` | Empty | Liveness ping/pong |
| `RPC_REQ` | `0x10` | Protobuf `RpcRequest` | Bidirectional RPC (client-to-kernel ops & kernel-to-client `APPROVAL_REQUEST`) |
| `RPC_RES` | `0x11` | Protobuf `RpcResponse` | Correlated RPC reply |
| `SYNC_HELLO` | `0x20` | Protobuf `SyncHello` | Topic cursors `(epoch, last_seq)` + device public key |
| `SYNC_DELTA` | `0x21` | Protobuf `SyncDelta` | Monotonic causal state deltas (`TURN_*`, `ITEM_*`, `APPROVAL_UPDATED`, `SANDBOX_UPDATED`, `TOOL_LOG`) |
| `SYNC_SNAPSHOT` | `0x22` | Protobuf `SyncSnapshot` | Full topic hydration on epoch jump or ring overflow |
| `BLOB_CHUNK` | `0x30` | Raw `[u16 idLen][id][bytes]` | Zero-JSON offloaded blobs > 64 KiB (`solir://blob/<sha256>`) |
| `PTY_CHUNK` | `0x31` | Raw `[u16 idLen][id][bytes]` | Zero-JSON interactive terminal byte stream |

## 4. Zero-Port Desktop Transport & Runtime Modes

`solird` operates strictly with zero HTTP/WS listening ports in two modes (defaulting to `<SOLIR_HOME>/run/solird.sock`):

1. **Parent-Managed Desktop Sidecar (`solird --socket <path> --handshake-stdin`)**: The desktop shell writes a single JSON line (`{ bootSecret, devicePubKey, hostName }`) to `solird` stdin (never passed via CLI flags). `solird` binds the socket, sets `0600` permissions, emits a single-line JSON ready banner on stdout, and monitors stdin for EOF. If the desktop shell exits or crashes (`kill -9`), stdin hits EOF and `solird` immediately cleans up child agent process groups and removes its socket file (`ExitWithParent`).
2. **Resident Daemon & `slr` CLI (`solird --resident`)**: Writes `0600` `<SOLIR_HOME>/run/{solird.sock,solird.token,solird.pid}` and stays alive across stdin EOF until explicitly stopped; `cmd/slr` connects over the Clef UDS socket via `internal/clefclient`.
3. **UI Dev Preview**: `pnpm dev` launches Vite HMR against a tree-shaken dev-only mock host (`@solir/dev-host-modules`, 0 bytes in `apps/canvas/dist`).

## 5. Dual-Boundary OS Sandbox & Opt-In Tool Discovery

### Relocatable 3-Layer `<SandboxRoot>`

- Default OS location: `~/Library/Application Support/Solir/sandbox` (macOS), `%LOCALAPPDATA%\Solir\sandbox` (Windows), `${XDG_DATA_HOME:-~/.local/share}/solir/sandbox` (Linux). Relocatable anytime via `CLEF_OP_SANDBOX_MOVE_ROOT`.
- Internal layout: `bin/` (Solir-managed CLI binaries), `profiles/<default|work>/home/` (isolated virtual `HOME` & `XDG_*`), and `sessions/<id>/{config,tmp,artifacts}/` (ephemeral per-session workspace destroyed on deletion).

### Scoped Host Access & Live Approval Capsules

- **OS-Native Drivers (`internal/sandbox`)**: macOS Seatbelt (`sandbox-exec`), Linux `bubblewrap`, Windows Restricted Token behind `SandboxDriver`.
- **Path Grants**: R/W authorized workspace directories + explicit R/O reference folders + immutable `ProtectedPaths` (`~/.ssh`, `~/.aws`, `~/.kube`, `~/.gnupg`, `~/Desktop`, `~/Documents`, `~/Downloads`, `~/Library/Keychains`, `.env`, `*.pem`, host `~/.claude`/`~/.codex`).
- **Embedded `NetworkProxy`**: Blocks direct external sockets inside the sandbox; passes default LLM/registry domains silently; pauses unknown domains live on the single `CONNECT` goroutine and issues reverse `APPROVAL_REQUEST` (`ONCE` / `PROJECT` / `DENY`) without killing the agent.
- **Opt-In Discovery (`DiscoveryAccess`)**: Zero silent host scanning on startup. Host `PATH` / `mise` shims and CLI login checks run only after explicit user consent via a compile-time `DiscoveryGrant`.

## 6. Formal Verification

`make check-formal` runs TLC and Lean 4 (fail-closed) over `formal/clef/ClefSync.tla`, `formal/clef/CoordinationWave.tla`, and `formal/clef/ClefInvariants.lean` (plus `formal/i18n/SolirI18nOta.tla` and `formal/i18n/SolirI18nProofs.lean`):

- `CausalMonotonicity` & `EpochFencedCausalSync`
- `NoUnsignedApproval` (`INV-09`)
- `TrustTierEnforcement` & `NoPlaintextSecretOnDisk`
- `ProtectedPathsBlocked` (`INV-12` + `DiscoveryAccess`)
- `EventualSync` (temporal liveness)

## Related Concepts

- [Clef Trust & Secrets Test Case](/quality/test-cases/tc-clef-trust-and-secrets.md)
- [Execution Environments](/business/domain/execution-environments.md)
- [Code Design Standard](/technical/standards/code-design.md)
