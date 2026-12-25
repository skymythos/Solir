# Solir End-to-End Regression Suite

This directory holds repeatable local end-to-end and desktop UI regression suites for Solir.

## Targets

- `make test-e2e`: runs `scripts/run-e2e.sh` (standalone `solird` + `slr` CLI over UDS) and `.agents/skills/verify-solir/scripts/prove-solird-live.sh` (zero-port `0600` UDS, live `stdin` secret sync, `ExitWithParent`, two-tier trust matrix, and macOS Seatbelt dual-boundary sandbox).
- `make test-cua`: runs `tests/e2e/cua-lease-runner.sh`, which allocates a private `cua-driver` daemon and a `1600x1040` virtual display lease, launches `dist/Solir.app` with `SOLIR_BACKGROUND_LAUNCH=1` and a disposable `SOLIR_HOME`, executes `tests/e2e/desktop-cua-suite.mjs` through `scripts/solir-virtual-display.mjs`, and tears down only the owned processes and display lease.
- `make test-regression`: runs `tests/e2e/run-local-regression.sh` (`--all` default, `--headless-only`, or `--cua-only`).

## Native CUA Journeys (`desktop-cua-suite.mjs`)

1. `destinations`: hydrates sidebar and visits Automation, Agents, Plugins, Settings, and Back.
2. `projectOnboarding`: adds a disposable Git repository (`sample-repo`) and confirms it appears in the sidebar.
3. `workbench`: opens Workbench Files, Changes, Terminal, Browser, Full view, Restore split view, and Close.
4. `chatControls`: toggles Summary, opens New Chat, and creates a new project thread.
5. `computerUse`: toggles built-in Desktop Control ON/OFF in Settings -> Safety & Isolation, verifying `Ready`/`Off` UI status, embedded `cua-driver` child lifecycle, and `0600` socket creation/removal.
6. `modelManagement`: enables Local Agent CLI Discovery, re-scans CLIs (`Claude Code` detected), creates a Custom Provider in Models & Engines, and removes it.
7. `skillsAndChat`: discovers a host skill in Plugins -> Skills & Tools, mounts it via `/` slash menu in Composer, sends a message to the deterministic `SOLIR_CLAUDE_BIN` fixture inside Darwin Seatbelt, and asserts the streamed reply echoes `[Mounted Skill: ...]`.
8. `superAgent`: enters `sample-repo` Main Coordinator (`Auto-dispatch`), runs a dispatch prompt that calls `solird coordinator-call --tool project_dispatch_thread`, and verifies the delegated worker sub-thread on Tasks Overview.
9. `embeddedBrowser`: navigates the embedded native `WKWebView` browser to a local loopback HTML fixture (`127.0.0.1`), verifies load hit count and AI page annotation mode enter/exit controls.

## Isolation Guarantees

- Tests never attach to or mutate an existing `/Applications/Solir.app` instance, user `~/.solir` state, `~/Library/Application Support/Solir/sandbox`, or OS Keychain (`SOLIR_KEYCHAIN_MODE=memory`).
- `SOLIR_HOME/meta/sandbox.json` redirects Seatbelt layout storage into the disposable scratch directory.
- Deterministic local chat and coordinator turns run through `tests/e2e/cua-fixtures.mjs` (`SOLIR_CLAUDE_BIN`) with zero paid external LLM API calls.
- Native UI actions stay strictly in `delivery_mode: "background"` on a private virtual display (`SOLIR_WINDOW_BOUNDS` outside `(0, 0)`), with no tray icon, global shortcut registration, or app activation.

## Evidence

- Headless daemon proof: `.solir-verify-evidence/<timestamp>-<pid>/summary.json`
- CUA desktop proof: `.solir-verify-evidence/cua-<timestamp>-<pid>/cua-desktop-summary.json` and captured `*.png` screenshots
