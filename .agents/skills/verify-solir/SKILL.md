---
name: verify-solir
description: >-
  Live end-to-end verification runbook for Solir (zero-port solird UDS daemon,
  @solir/canvas WebView bundle, macOS Solir.app Tauri IPC, and dual-boundary sandbox). Use before
  shipping or claiming a Solir feature, bridge change, trust policy, or sandbox fix works:
  follows the pstack 6-section contract (Launch, Doctor, Drive, Evidence, Cleanup, Helpers)
  and preserves timestamped proof artifacts on disk.
---

# Verify Solir (Live Proof Skill)

Follow [the workflow](../../../docs/workflow.md). Only the lead drives affected live journeys. Do not launch a daemon for docs, tooling or pure presentation review. A preview cannot establish native behavior. For a visual delivery, bind the actual build and source inputs with `product:check begin` before the first action. Capture each scenario, record concrete observations and gaps, then seal and deliver. The live daemon summary is separate evidence for the probe only.

## Virtual desktop

Apply [desktop isolation](../../../docs/workflow.md#desktop-isolation). For Canvas, import `withCanvasDisplay` from `scripts/solir-canvas-display.mjs` and supply the installed Playwright Chromium launcher. Run the batch once, with one `scene(options, async (page, signal) => ...)` per case. The browser provides the virtual screen and each scene gets a new isolated context. Use the built local Canvas entry. Never create a system display for a browser, a preflight or a retry. A headless run cannot certify native behavior.

For native evidence run `make test-cua` from the checkout containing the fresh signed `dist/Solir.app`. Its [lease runner](../../../tests/e2e/cua-lease-runner.sh) starts a dedicated driver, creates the private display for the suite and verifies cleanup. See [native journeys](../../../tests/README.md) for focused runs. The runner transfers one private virtual display lease via `SOLIR_QA_SOCKET` in a private directory, `SOLIR_QA_SESSION` starting with `solir-qa-` and `SOLIR_QA_DISPLAY_ID`. The runner must also reclaim the session on worker death. The runner calls `node scripts/solir-virtual-display.mjs` once inside the lease. This read-only preflight cannot issue a lease when run alone. Missing lease, blocked driver, or unknown ownership stops native testing. Never retry on the user's desktop, launch a shared driver or edit ColorSync profiles.

Call `withVirtualDisplay(async ({ bounds, home, attach, signal, defer }) => ...)` once per native suite. Start only a verified background test build with `SOLIR_WINDOW_BOUNDS` and the supplied `SOLIR_HOME`. Immediately register a bounded stop and wait via `defer`, observe abort, and record its PID and window ID. A bare `target/debug/Solir` launch can steal focus. Close the test instance before releasing its display. The harness removes only its leased display and checks the result.

Use `const win = attach(pid, windowID)`, then `win.snapshot(path)` for the exact window and `win.press(row)` or `win.setValue(row, value)` on one AX element from the latest snapshot. Re-read after every action. Never use raw input calls, `bring_to_front`, foreground retries, global keys, paste or coordinate clicks. A refused popup stays unverified. In the callback's `finally`, close and await the owned process before returning. The harness releases only its own display. Do not run an interactive probe during unattended checks.

## 1. Launch

For design evidence follow [preview the current page](../../../docs/workflow.md#preview-the-current-page). Inspect the recorded original and changed builds at the same size. Check at least one unchanged neighboring control. Reject detached mock pages, stale captures and screenshots composited to resemble a running app. Keep Canvas fixture results separate from native verification.

Choose the surface(s) affected by the change:

* **Headless Native-Host Sidecar (`solird` Zero-Port UDS Mode — Primary)**:
  Build and launch via the live probe helper (spawns `bin/solird --socket <tmp.sock> --handshake-stdin`
  inside an isolated `SOLIR_HOME` and waits for the JSON `readyBanner` on `stdout`):
  ```bash
  go build -o bin/solird ./cmd/solird
  bash .agents/skills/verify-solir/scripts/prove-solird-live.sh
  ```
* **Native macOS Desktop App (`dist/Solir.app`, packaged Tauri surface)**
  Rebuild when the bundle is missing or stale. Use the lease runner for every launch.
  ```bash
  SOLIR_REQUIRE_CUA_DRIVER=1 make build-macos
  make test-cua
  ```
  Check the full summary for private socket mode `0600`, no control-plane TCP listeners, sidecar exit with its parent, and display release. Use the separate live probe for `stdin` secret sync.
* **Local UI Dev Preview (`vite dev` only, mock host — never shipped to prod)**:
  ```bash
  pnpm dev
  ```

## 2. Doctor

Use this pre-flight for the native probe. The live helper already runs it:

```bash
bash .agents/skills/verify-solir/scripts/doctor.sh
```

Doctor verifies:
1. `solird --version` runs cleanly (builds `bin/solird` if missing).
2. `node scripts/check-native-spec.mjs` passes (21/21 desktop real dispatch, 16/16 truthful mobile, single-channel `solirBridge`, 21/21 `@solir/stave` consumption, live Swift symbol checks), `node scripts/check-swift-guard.mjs` passes, and `node scripts/check-i18n.mjs` passes all 4 gates (including Gate 4 Zero-CJK).
3. `go run scripts/solir-go-guard.go` passes (0 `//nolint`, 0 `os/exec` escapes, 0 silent discards).
4. Production native canvas bundle (`apps/canvas/dist/assets`) passes `check-prod-no-dev-glass.mjs` (0 KB WebGL2) and `check-prod-no-mock.mjs` (0 bytes `MockLink` / dev host).
5. On macOS, `dist/Solir.app` (if built) links against SDK >= 26.0 via `otool -l`.

## 3. Drive

Consult [features/README.md](./features/README.md) and drive every feature touched by your change:

* **Live Daemon, Trust Matrix & Private `stdin` Secret Stream** — run:
  ```bash
  bash .agents/skills/verify-solir/scripts/prove-solird-live.sh
  ```
  This drives a real `bin/solird` binary end-to-end:
  1. Verifies `0600` Unix socket permissions and **zero control-plane / non-loopback TCP ports** on the UDS sidecar PID (at most 1 loopback-only ephemeral `127.0.0.1:<port>` for the embedded sandbox `NetworkProxy`).
  2. Sends Line 1 `stdinHandshake` with initial secrets, then streams a live NDJSON `secrets.sync` update over `stdin`.
  3. Runs the live Go 2-tier trust matrix, stdin secrets pipeline, and Darwin Seatbelt tests (`TestAuthorizeOpEnforcesTwoTierNativeMatrix`, `TestGatewayRejectsRemoteLocalHostOpsAndSyncsHostSecrets`, `TestSolirdUnixSocketHandshakeAndExitWithParent`, `TestDarwinSeatbeltEnforcesDualBoundaryIsolation`).
  4. Closes the parent `stdin` pipe and asserts `solird` terminates promptly (`ExitWithParent`) with zero orphan processes.
* **Tauri Desktop Shell** — drive through the [virtual desktop harness](#virtual-desktop) when desktop chrome, embedded browser, terminal, or `solirBridge` behavior changes; confirm `lsof -nP -iTCP -sTCP:LISTEN` shows **0 listening control-plane sockets** for the desktop shell and its child `solird`.
* **Local Screenshot Certification (Required for UI Milestones / Stage 3)** — capture real local window screenshots into `.solir-verify-evidence/<run-id>/` (and worker brain folder for Swarm UI timelines) and visually inspect every screenshot via `read_file` to confirm layout, native vibrancy/chrome, theme parity, and zero leaked secrets.
* **Live Local Codex ACP Connectivity Test (Required for Stage 3)** — verify end-to-end live connectivity from `solird` / desktop shell to the local Codex CLI/ACP backend under explicit opt-in & sandbox boundaries, recording clean redacted logs and screenshot proof.

## 4. Evidence

The live daemon probe writes timestamped proof files to:

```text
.solir-verify-evidence/<YYYYMMDD-HHMMSS>-<pid>/
├── doctor.log               # Full Doctor check output
├── ready-banner.json        # Real stdout readyBanner from bin/solird
├── uds-checks.log           # Socket mode (0600), zero-TCP lsof proof, stdin secrets.sync, ExitWithParent timing
├── trust-and-sandbox.log    # Real Seatbelt / trust-policy / handshake-stdin test output
└── summary.json             # Machine-readable PASS/FAIL ledger with timestamps
```

For UI runs, save screenshots into the same run directory (`web-*.png` / `macos-*.png`).
Never claim the daemon probe succeeded without citing the exact run directory and checking `summary.json` shows `"status": "PASS"`.

## 5. Cleanup

* `prove-solird-live.sh` uses a `trap cleanup EXIT` handler that closes the `stdin` FD, kills any stray child PID, and removes its temporary `SOLIR_HOME` and `.sock` file.
* For manual `solird` / `Solir.app` sessions, stop the daemon (`kill <pid>`) and confirm `pgrep -f "solir-verify-"` returns empty.
* **Iron Rule**: Cleanup MUST destroy temporary processes, sockets, and scratch homes, and **MUST NEVER delete `.solir-verify-evidence/<run-id>/`**.

## 6. Helpers & Maintenance Loop

* [scripts/doctor.sh](./scripts/doctor.sh) — Pre-flight environment, binary, and anti-hollowing check.
* [scripts/prove-solird-live.sh](./scripts/prove-solird-live.sh) — Automated Launch → Doctor → Drive → Evidence → Cleanup proof runner.
* [features/README.md](./features/README.md) — Feature map indexing all user-facing and security-boundary flows.

### Maintaining This Skill (Anti-Drift)

Whenever you change `cmd/solird` CLI flags, `proto/solir/clef/v1/` RPCs, `NativeModules` methods, or macOS `solirBridge` envelopes:
1. Update the affected file in `features/` immediately in the same PR.
2. Re-run `bash .agents/skills/verify-solir/scripts/prove-solird-live.sh` to prove the updated skill itself passes end-to-end before finishing.
