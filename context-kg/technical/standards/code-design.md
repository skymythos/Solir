---
type: Code Design Standard
title: Solir Code Design Standard & Architectural Invariants (INV-01 – INV-13)
description: Consolidates Solir's non-negotiable engineering rules, complexity thresholds, security boundaries, and INV-01 through INV-13 machine-verified invariants.
tags: [standard, code-design, invariants, static-analysis, security, poteto-pyramid]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: agents-md
    resource: ../../../AGENTS.md
    title: Solir Agent Engineering & Verification Contract
  - id: oxlintrc
    resource: ../../../.oxlintrc.json
    title: Oxlint Configuration
  - id: golangci
    resource: ../../../.golangci.yml
    title: golangci-lint Configuration
  - id: go-guard
    resource: ../../../scripts/solir-go-guard.go
    title: Go AST & Security Guard
---

# Solir Code Design Standard & Architectural Invariants

Every rule below is enforced deterministically via the **Poteto Pyramid** (`Codebase -> Static Analysis -> Verification -> Prose -> Human Review`). Recurring defects must be encoded into types, static guards, or formal specs rather than prose alone.

## 1. Non-Negotiable Engineering Rules

| Constraint | Strength | Enforcement | Rationale / Exception |
| --- | --- | --- | --- |
| **English-Only / Zero CJK** | Mandatory | `scripts/solir-go-guard.go`, `scripts/check-i18n.mjs` Gate 4 | Chinese text is permitted only in `packages/i18n/locales/zh-CN/*.json` and generated lookup tables. |
| **Zero Prose Comments in Hand-Written Code** | Mandatory | Code review & AST hygiene | Keep only syntax-required generated headers or formal spec delimiters; prefer crisp names and small functions. |
| **Zero Escape Hatches** | Mandatory | `scripts/solir-go-guard.go`, `scripts/check-ts-no-escape.mjs` | Forbids `//nolint`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, and `oxlint-disable`. Fix root causes or adjust global rule config. |
| **Zero Silent Discards in `solird`** | Mandatory | `scripts/solir-go-guard.go` | No `_ = call(...)` outside `defer` cleanup in `internal/{auth,bus,clef,daemon,localenv,maas,sandbox,supervisor,tools}`. |
| **Sandbox Execution Boundary** | Mandatory | `scripts/solir-go-guard.go` | Never import `os/exec` outside the explicit allowlist; route agent execution through `internal/sandbox`. |
| **Deterministic Go Tests** | Mandatory | `scripts/solir-go-guard.go` | Forbids bare `time.Sleep(...)` in `*_test.go`; use Go `testing/synctest` or channel synchronization. |
| **No Raw Protobuf Byte Scrubbing** | Mandatory | Code review & `internal/clef` tests | Scrub via `SecretScrubber.ScrubProto` before `proto.Marshal`. |
| **Guard clauses and flat control flow** | Mandatory | `pnpm quality:policy`, `.oxlintrc.json`, `.golangci.yml` | Keep ordinary two-way branches. Drop redundant alternatives after an early exit. Allow at most two successive `else if` clauses. TS depth is at most two and Go depth at most three. |
| **No ternary expressions** | Mandatory | `pnpm quality:policy`, `scripts/oxlint-stave-plugin.mjs` | The ban includes manual JSX children, attributes and Swift conditional expressions. Use guards, lookup tables or helpers. Conditional types and optional chaining remain valid. |
| **Named business limits and protocol values** | Mandatory | `pnpm quality:policy` | Name thresholds, capacities, durations, retry limits and form bounds. Share constants with the parser where semantics and units match. Use named discriminants or a closed type for protocol states, methods and events. Basic zero and unit bounds remain valid. |
| **Deadline ownership** | Mandatory | `pnpm quality:policy`, [receipt rules](../../../docs/architecture.md#deadlines-and-receipts) | Select a named operation. Only the transport, scheduler or resource owner sets a limit. Expiry alone cannot confirm a successful result. Verify late, replaced and cancelled operations. |
| **Module and duplication budgets** | Mandatory | `pnpm quality:architecture`, `pnpm quality:unused` | Reject clone blocks, files above 500 effective lines, new oversized or highly connected directories, dependency regressions and unused web code. See the [measurement rules](../../../CONTRIBUTING.md#read-the-dependency-matrix). |
| **Parse, Don't Validate** | Mandatory | Code review & typed boundaries | Parse untrusted inputs once at entry boundaries into immutable typed values. **Exception**: security trust boundaries (`internal/{sandbox,auth,bus,clef}`) retain independent defense-in-depth assertions. |

## 2. Architectural Invariants (`INV-01` – `INV-13`)

| ID | Invariant | Enforcement Mechanism |
| --- | --- | --- |
| **INV-01** | **Unidirectional Acyclic DAG & Zero Side-Effects in UI**: `packages/ui-react` never calls `fetch`, `WebSocket`, `localStorage`, or native host globals directly, and never imports from `apps/*`. `packages/stave` has zero React imports. | `.dependency-cruiser.cjs` + `.oxlintrc.json` |
| **INV-02** | **Zero Global Mutable Singletons**: Every client instance builds an isolated `StaveObjectGraph` and `zustand/vanilla` store via `createObjectGraph(...)`. | `packages/stave/src/di/objectGraph.ts` + Vitest isolation tests |
| **INV-03** | **Thin Device-Primitive `NativeModules`**: Native bridges expose only the 21 device primitives in `packages/native-spec` (16 universal `NativeBaseModules` + 5 desktop-only `file` & `computerUse` methods; zero domain RPCs). | `scripts/check-native-spec.mjs` + Rust `SUPPORTED_NATIVE_METHODS` |
| **INV-04** | **Serializable Exhaustive Intents**: UI and shell interactions converge on strongly typed, JSON-serializable `AppIntent` records dispatched via exhaustive `IntentRegistry` maps. | TypeScript strict mode + `packages/stave/src/intents/` |
| **INV-05** | **Monotonic Causal Event Ordering & Idempotency**: Every persisted event receives strictly monotonic `{epoch, seq}`; duplicate `idempotencyKey` submissions deduplicate cleanly. | `internal/sessionlog/log_test.go` + `internal/bus/bus_test.go` |
| **INV-06** | **Deterministic UI Rendering (Zero `useEffect`, Timers, or `switch`)**: Product React components forbid `useEffect`, `useLayoutEffect`, timers, `requestAnimationFrame`, and `switch`. | `.oxlintrc.json` + `scripts/oxlint-stave-plugin.mjs` |
| **INV-07** | **Atomic Block Subscriptions (0 Historical Re-Renders)**: Each `StreamBlockRow` subscribes solely to its own `blockId` via `useBlock(blockId)`. | `packages/ui-react/src/__tests__/stave.profiler.test.tsx` |
| **INV-08** | **Zero-Copy Large Payload Offloading (`solir://`)**: Payloads > 64 KiB offload to `attachments/<sha256>`; desktop uses Raw Binary IPC (`ArrayBuffer`). | `internal/sessionlog/log_test.go` + `apps/desktop/src-tauri/src/lib.rs` |
| **INV-09** | **Dual-Signed Non-Optimistic Approvals (`TrustModule`)**: Confirmation requires a device Keychain `Ed25519` signature + single-use nonce counter-signed by `solird`'s `ServerApprovedStamp` on an isolated Layer 2 / biometric surface. | `internal/auth/signing.go` + `internal/clef/gateway.go` + `formal/clef/ClefSync.tla` |
| **INV-10** | **3-Native-Shell Parity & Graceful Degradation**: 16 universal `NativeBaseModules` stay synced across `apps/desktop`, `apps/ios`, and `apps/android`, with 5 desktop-only methods gated strictly on `apps/desktop`. | `scripts/check-native-spec.mjs` |
| **INV-11** | **Post-Quantum TUF Update Verification**: Updates and mobile OTA bundles require both `Ed25519` and NIST FIPS 204 `ML-DSA-87` signatures plus TUF anti-rollback, freeze, mix-and-match, and exact-size checks. | `crates/pqc-updater` unit tests |
| **INV-12** | **OS-Native Dual-Boundary Sandbox & Opt-In Discovery**: Agent execution uses `internal/sandbox` with isolated `HOME`, immutable `ProtectedPaths`, embedded `NetworkProxy`, and zero silent host scanning before explicit `DiscoveryAccess` consent. | `internal/sandbox/driver_darwin_test.go` + `internal/tools/registry_test.go` + `formal/clef/ClefSync.tla` |
| **INV-13** | **Zero-Centralization P2P & BYO-Relay**: LAN mDNS and `iroh` 1.x P2P run without any official cloud account; self-hosted relay lives in `deploy/byo-relay/`. | `crates/native-modules` (`IrohClefBridge`) unit tests |

## 3. Complexity & Bundle Thresholds

- **TypeScript (`oxlint --deny-warnings`)**: Cyclomatic complexity `<= 10`, nesting depth `<= 3`, parameters `<= 4`, lines per function `<= 95`, lines per file `<= 260`, zero `any`, zero circular imports.
- **Go (`scripts/solir-go-guard.go`)**: Complexity `<= 12`, lines per function `<= 95`, nesting depth `<= 3`, zero CJK, zero `os/exec` escapes, zero silent discards.
- **Production Bundle (`scripts/check-prod-no-dev-glass.mjs`, `scripts/check-prod-no-mock.mjs`)**: 0 KB dev WebGL2 glass and 0 bytes `MockLink` in `apps/canvas/dist/`.

## Related Concepts

- [Route A Tauri 2 Desktop Unification ADR](/technical/adr/route-a-tauri-desktop-unification.md)
- [Test Case Coding Standard](/quality/standards/test-case.md)
