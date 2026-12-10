---
name: solir-architecture-taste
description: >-
  Solir's architectural taste principles, design-review rubric, unslop anti-hollowing audit,
  and /learn escalation ladder. Use before designing any new feature, protocol RPC, native
  bridge capability, sandbox policy, or refactor in Solir — and before opening a PR to strip
  out boilerplate, silent stubs, or architectural drift.
---

# Solir Architecture Taste (Foundational Principles & Unslop Rubric)

Throughput without quality is slop. Before writing code for any non-trivial Solir design,
apply these 6 principles — then run the **Unslop Self-Audit** before finishing.

## 1. The Six Solir Taste Principles

### P1. Native-Only Capability Tiering Over Silent Stubbing
Never fake a privileged native capability on a host that does not possess it, and never ship a degraded standalone browser surface.
* `@solir/native-spec` puts all 16 universal native primitives in `NativeBaseModules` (`cache`, `storage`, `hostUI`, `link`, `secureStorage`, `trust` — required on every Desktop & Mobile shell) and isolates desktop-only folder pickers in `desktop: { file? }` (2 methods).
* **Zero Standalone Browser Web**: Production `@solir/canvas` fails closed outside a native host; `vite dev` uses a tree-shaken dev-only preview host (`@solir/dev-host-modules`, 0 bytes in prod).
* **Mobile (iOS / Android)** exposes all 16 `NativeBaseModules` with `desktop: {}` — zero desktop-only `file.*` stubs.
* **Desktop (`apps/electron` primary Chromium shell; legacy `apps/macos` / `apps/desktop` kept compiling until retired)** exposes all 21 desktop methods (`NativeBaseModules` + desktop capabilities) with real OS implementations (`safeStorage`/Keychain, `systemPreferences.promptTouchID`, native menus, `vibrancy`/`hiddenInset`, `acceptFirstMouse`).
* **Electron Lightweight Budget**: Zero Node backend workers (Go `solird` owns all state/sandbox/git/indexing), single main Renderer process, lazy `WebContentsView` browser guests (0 extra processes until a browser tab opens), and arch-specific `arm64` + en/zh-CN pruned builds.
* In `@solir/stave`, controllers consume `ctx.native.secureStorage` and `ctx.native.trust` unconditionally, and check optional `ctx.native.desktop.file` cleanly for mobile compatibility.

### P2. Single-Custodian Secrets & Fail-Closed Trust Boundaries
Security boundaries are physical and unconditional — never guarded by `if (isDev)` switches.
* **OS Keychain Custody**: Native Desktop Hosts exclusively own the OS Keychain. WebView/Stave only gets write-only `setSecret` / `deleteSecret` and boolean `hasKey` (never `getSecret`; `StaveState` holds booleans only).
* **Private `stdin` Secret Stream**: Secrets flow strictly from parent Native Host → child `solird` over the OS-private `stdin` pipe (Line 1 handshake + live NDJSON `secrets.sync`) into RAM-only `RuntimeSecretStore` + `SecretScrubber`. Never add secret-carrying HTTP/WS/Clef RPCs.
* **2-Tier Native `ClefOp` Trust Matrix**: Every `ClefOp` MUST be exhaustively classified in `internal/clef/trust_policy.go` (`TrustPairedDevice`, `TrustLocalHostOnly`) and enforced unconditionally in `Gateway.handleClientRPC` (unknown/unpaired transports fail closed on every op).

### P3. Microkernel Unification & Single-Channel Native Bridge
Keep the control plane narrow, binary, and single-source-of-truth.
* One wire protocol: Protobuf v3 under `proto/solir/clef/v1/` over 5-byte binary frames (`internal/bus`, `packages/protocol`), including `FrameKindPTYChunk (0x31)` for interactive terminals. Never add an HTTP server or ad-hoc REST JSON glue endpoints to `solird` or Electron main.
* Single host bridge channel (`solirBridge` in Electron preload / macOS `WKScriptMessageHandler`) with 16ms coalesced `projection.patch` and batched `link` frames; zero duplicate host-side tab/UI state stores (`@solir/stave` + `solird` are the sole source of truth).
* Strictly zero HTTP/WS TCP ports in `solird` and desktop shell: `solird --socket <0600-uds> --handshake-stdin` + `solir://` custom protocol serving bundled `@solir/canvas` assets.

### P4. Dual-Boundary Sandbox, Opt-In Discovery & Dual-Lane PTY/Browser
Respect user consent and isolate agent runtime artifacts from host identity.
* **Zero silent scanning**: `DiscoveryAccess` defaults to `false`; all host scanners MUST require a compile-time `sandbox.DiscoveryGrant` capability token before scanning `PATH` or host auth/config files.
* **Immutable protected paths**: `~/.ssh`, `~/.aws`, `~/.kube`, `~/.gnupg`, `~/Desktop`, `~/Documents`, `~/Downloads`, `.env`, and key files are permanently blocked (lexical + `EvalSymlinks` + raw control-char validation).
* **Live egress elevation**: Unknown outbound domains pause cleanly in `NetworkProxy` for live `APPROVAL_REQUEST` (`ONCE` / `PROJECT` / `DENY`).
* **Dual-Lane Interactive Terminal**: Agent execution is 100% P4-sandboxed. User interactive terminals run via `solird` UDS `0x31` (`PTY_PROFILE_SANDBOXED` default with Seatbelt/bwrap + `ProtectedPaths` + sandbox Auto-allow; explicit `TrustLocalHostOnly` `PTY_PROFILE_HOST_SHELL` visibly badged and physically invisible/unwritable to agents).
* **Hardened Partitioned Embedded Browser**: Regular user browsing uses isolated named partition (`persist:solir-browser`); sandbox/cloud previews use non-persistent partitions cleared on close; guest views enforce `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, default-deny permissions; agent `CLEF_OP_BROWSER_ACTION` requires explicit authorization + `NetworkProxy` / loopback guardrails + live agent-active banner.

### P5. Zero Hollowing & Clean Cut (No Backward-Compat Cruft)
When redesigning a contract, cut cleanly and wire 100% of it end-to-end.
* Every method declared in `NativeModules` MUST be genuinely consumed inside `@solir/stave` and have an explicit real dispatch arm on desktop hosts (enforced by `scripts/check-native-spec.mjs`).
* Delete superseded adapters, dead fallback handlers, and orphaned endpoints in the same change.
* Never insert escape hatches (`//nolint`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `oxlint-disable`, `#[allow(...)]`). Fix the root cause.

### P6. Cohesive Metaphor & Idiomatic American English Naming
Keep domain terminology crisp, natural, and consistent across Go, TS, Rust, Swift, Kotlin, and Protobuf. Read [references/naming-glossary.md](./references/naming-glossary.md) before naming new modules, proto messages, or intents.

## 2. Unslop Self-Audit (Run Before Claiming Done)

Ask these 6 questions against your diff before running final gates:
1. **Did I add any fake stub or silent catch-all (`_ => Ok(...)`, `return null` placeholder)?** If yes, delete it or tier the capability honestly.
2. **Did any secret, token, or privileged operation cross into WebView JS state or WebSocket?** If yes, move it back to Native Host / `stdin` / `TrustLocalHostOnly`.
3. **Did I add a parallel channel, HTTP endpoint, or duplicate state store where Clef / `solirBridge` / `StaveState` already owns it?** If yes, collapse it.
4. **Did I leave any dead method, dead fallback, or unused parameter behind?** If yes, delete it now.
5. **Can any invariant I just explained in prose be enforced by a type, `solir-go-guard.go`, `check-native-spec.mjs`, or `.tla` instead?** If yes, encode it there.
6. **Did I prove it live with `verify-solir` (not just unit tests)?** If it touches runtime/bridge/sandbox/trust, run `verify-solir` and cite the evidence run ID.
7. **Did I satisfy code-taste & formal hygiene?** Zero unauthorized CJK, zero prose comments, zero runtime ternaries, L0-only input parsing, and `make check-formal` green (0 `sorry`, 0 TLC errors) whenever protocol/trust/sandbox/PTY/i18n changed.

## 3. Compounding Taste via `/learn` (Poteto Pyramid Escalation)

Whenever the user corrects a design choice or a subtle bug recurs, recommend `/learn` and sink the lesson as deep down the pyramid as possible:

1. **Types & IDL** (`proto/solir/clef/v1/`, `packages/native-spec/`, unexported Go structs) — strongest, zero runtime cost.
2. **Zero-FP Static Guards** (`scripts/solir-go-guard.go`, `scripts/check-native-spec.mjs`, `.golangci.yml`, `.oxlintrc.json`, `.dependency-cruiser.cjs`).
3. **Live & Formal Verification** (`.agents/skills/verify-solir/features/`, `formal/*.tla`, `.agents/skills/verify-solir-formal/`).
4. **Taste Skill Prose** (this `SKILL.md` or `references/naming-glossary.md`) — only for judgment calls that cannot be statically decided.
