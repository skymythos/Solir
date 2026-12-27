# Solir end-to-end regression suite

## Local commands

- `make test-e2e` runs the standalone `solird` and `slr` CLI over a Unix domain socket, then verifies socket permissions, local secret sync over stdin, parent exit, two-tier trust and the macOS Seatbelt boundaries.
- `SOLIR_REQUIRE_CUA_DRIVER=1 make build-macos` builds a desktop bundle with the embedded driver. Rebuild after source changes. A matching version and a valid signature alone cannot establish freshness.
- `make test-cua` runs the native desktop journeys below. It requires an unlocked, active macOS console, an awake primary display, and an installed `cua-driver` with Accessibility and Screen Recording access.
- `SOLIR_CUA_ONLY=workbench,skillsAndChat make test-cua` runs those journeys in suite order and prepares their prerequisites. Empty, unknown or duplicate names fail before a display is allocated. Unset the variable for full verification.
- `make test-regression` runs both suites. After building, `bash tests/e2e/run-local-regression.sh` also accepts `--headless-only` or `--cua-only`.

## Native desktop journeys

1. `destinations` checks that Automations, Agents, Plugins and Settings each render the expected controls before returning to chat.
2. `projectOnboarding` reviews access to a disposable Git repository and checks that `sample-repo` appears in the sidebar.
3. `workbench` opens pinned Files, Changes and Terminal tabs, checks the selected tab and its contents, enters full view, restores split view and closes the panel. A read-only thread must show the worktree requirement. No shell runs.
4. `chatControls` opens and closes Summary, opens New Chat and creates a project thread. Check sidebar search separately in headless Canvas because the macOS input indicator can leave the leased display.
5. `superAgent` selects Auto-dispatch in the project coordinator, dispatches a worker through the real `solird coordinator-call` command, opens the delegated thread from Tasks Overview and checks the worker reply.
6. `computerUse` checks Desktop Control in Safety & Isolation. It observes Ready and Off, the embedded driver process and the creation and removal of its private socket.
7. `modelManagement` enables Local Agent CLI Discovery, saves an anonymous test provider, rejects outbound access to the exact fixture host, observes zero available models and removes the provider. It checks the local CLI choices in New Project and revokes discovery.
8. `skillsAndChat` grants discovery in a fresh profile and mounts the disposable `solir-qa-notes` skill from the slash menu. The streamed reply must confirm the skill name and body before the test revokes discovery.
9. `embeddedBrowser` opens a loopback URL from the new tab search in WKWebView, checks a request to the fixture, verifies entry into and exit from annotation mode and closes the panel.

## Isolation and evidence

The runner verifies the executable bundle, version and code signature before allocating a private driver session and a 1600 × 1040 virtual display. It rejects a primary or mirrored display. A background Solir window must start on the lease. All actions use fresh, window-scoped accessibility snapshots. Refused actions stop the run without retrying in the foreground.

Seven groups share the lease sequentially. Navigation, project, threads, desktop control, providers, skills and browser each get a fresh app, disposable `HOME`, `SOLIR_HOME`, sandbox storage and in-memory keychain. Project and threads each onboard a separate local repository through the UI. A local CLI fixture supplies deterministic replies under Seatbelt. The suite requires no personal skill files, provider credentials or paid model calls. The native flow excludes the More tools popup and secure API key entry because the driver cannot reliably operate them in the background.

The runner creates a short private directory under `/tmp` to keep each sidecar socket inside its profile's `run` directory. No shell environment override is needed.

A missing view fails the journey and blocks later steps in its group. Independent groups can run only after cleanup succeeds. Lost isolation, refused input and unconfirmed cleanup stop the entire run. On normal teardown the runner signals the app alone, checks that the sidecar exits, then reclaims the owned process group and profile.

- The daemon proof is `.solir-verify-evidence/<timestamp>-<pid>/summary.json`.
- Desktop evidence lives in `.solir-verify-evidence/cua-<timestamp>-<pid>/`. Each journey records its duration, assertions and screenshot paths. Every screenshot needs a valid PNG and a corresponding accessibility snapshot in its group.
- The runner updates `cua-desktop-pending.json` during execution. It publishes `cua-desktop-summary.json` only after all nine journeys, evidence checks, owned process cleanup, driver lease release and macOS display removal succeed.
- A successful selection writes `cua-desktop-focused.json` even when it selects all nine names. A failed or blocked run writes `cua-desktop-failure.json` when cleanup can finalize the report. Pending files and standalone captures cannot certify success.
