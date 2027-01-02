# Solir end-to-end regression suite

## Local commands

- `make test-e2e` runs the standalone `solird` and `slr` CLI over a Unix domain socket, then verifies socket permissions, local secret sync over stdin, parent exit, two-tier trust and the macOS Seatbelt boundaries.
- `SOLIR_REQUIRE_CUA_DRIVER=1 make build-macos` builds a desktop bundle with the embedded driver. Rebuild after source changes. A matching version and a valid signature alone cannot establish freshness.
- `make test-cua` creates a private driver session and display lease, runs the native desktop journeys and verifies teardown. The runner invokes `node scripts/solir-virtual-display.mjs` inside the lease for read-only preflight. Starting the preflight alone cannot allocate a display. The suite requires an unlocked, active macOS console, an awake primary display, and an installed `cua-driver` with Accessibility and Screen Recording access.
- `SOLIR_CUA_ONLY=workbench,skillsAndChat make test-cua` runs those journeys in suite order and prepares their prerequisites. Empty, unknown or duplicate names fail before a display is allocated. Unset the variable for full verification.
- `make test-regression` runs both suites. After building, `bash tests/e2e/run-local-regression.sh` also accepts `--headless-only` or `--cua-only`.

## Native desktop journeys

1. `destinations` checks that Automations, Agents, Plugins and Settings each render the expected controls before returning to chat.
2. `projectOnboarding` reviews access to a disposable Git repository and checks that `sample-repo` opens in Automatic mode with an empty Threads panel.
3. `workbench` opens pinned Files, Changes and Terminal tabs, checks the selected tab and its contents, enters full view, restores split view and closes the panel. A read-only thread must show the worktree requirement. No shell runs.
4. `chatControls` visits Files, Project and Threads, closes and reopens Summary, opens New Chat and creates a read-only project thread. Check sidebar search separately in headless Canvas because the macOS input indicator can leave the leased display.
5. `superAgent` checks the Automatic default in the project coordinator and selects the same menu entry, dispatches a worker through the real `solird coordinator-call` command, opens the delegated thread from Overview, marks it resolved and reopens it. The follow-up verifies saved memory and reuses the same thread. The first message must open both results.
6. `projectSuggestions` checks the two execution modes, expands and closes Advanced settings to inspect the five inherited limits, selects Manual, then holds a main turn on a private pipe until one follow-up appears in the queue. The real coordinator accepts a read-only task suggestion. The test reviews it, starts the task, checks the actual CLI model and effort in both conversations, asks a follow-up in the right panel and brings the latest answer back to the existing unsent draft. Use `SOLIR_CUA_ONLY=projectSuggestions make test-cua` to run it alone.
7. `computerUse` checks Desktop Control in Safety & Isolation. It checks the named switch and both macOS permission badges. Ready requires both grants. A running driver with either grant missing must say Permissions required. The journey verifies the embedded process, its private socket and removal on return to Off without opening System Settings or changing permissions.
8. `modelManagement` enables Local Agent CLI Discovery, saves an anonymous test provider, rejects outbound access to the exact fixture host, observes zero available models and removes the provider. It checks the local CLI choices in New Project and revokes discovery.
9. `skillsAndChat` grants discovery in a fresh profile and mounts the disposable `solir-qa-notes` skill from the slash menu. The streamed reply must confirm the skill name and body before the test revokes discovery.
10. `embeddedBrowser` opens a loopback URL from the new tab search in WKWebView, checks a request to the fixture, verifies entry into and exit from annotation mode and closes the panel.
11. `projectDelivery` switches to Manual and starts a read-only task and an edit in one confirmation. Both fixture workers claim success. Only the read-only result can complete without a patch. The edit needs attention and the original working tree stays unchanged.
12. `sparseWorkspace` onboards a non-Git parent directory containing a nested child repository, dispatches a writable sparse workspace worker with the original folder mounted read-only, reviews the diff, and applies `AGENTS.md` via SHA-256 CAS without creating `.git` in the root.

The Auto and Full Access journeys run the same delegated documentation check. Auto requires one approval inside the requesting worker. Full Access requires zero approval prompts. Both journeys verify the command receipt and the original repository.

## Isolation and evidence

The runner verifies the executable bundle, version and code signature before allocating a private driver session and a 1600 × 1040 virtual display. It rejects a primary or mirrored display. A background Solir window must start on the lease. All actions use fresh, window-scoped accessibility snapshots. Refused actions stop the run without retrying in the foreground.

The Dock is shared across displays. The suite creates one disposable, locally signed copy of the app in the private runner directory. It uses the `ai.solir.desktop.cua` identifier, declares `LSUIElement` before launch and removes the production URL handler. The runner verifies the copy before every launch and checks the process identity and accessory policy at startup and completion. An isolation failure stops the suite. The original application stays unchanged. Run `node --test tests/e2e/cua-dock.test.mjs` to check the bundle safeguards without starting a GUI.

Nine groups share the lease sequentially. Navigation, project, threads, proposals, desktop control, providers, skills, browser and delivery each get a fresh app, disposable `HOME`, `SOLIR_HOME`, sandbox storage and in-memory keychain. Project, threads, proposals and delivery each onboard a separate local repository through the UI. A local CLI fixture supplies deterministic replies under Seatbelt. The suite requires no personal skill files, provider credentials or paid model calls. The native flow reads the enabled model control and checks the model applied by each CLI invocation. Test choosing a menu item separately in headless Canvas. Native popup actions and secure API key entry can disturb the user's desktop and remain excluded.

The runner creates a short private directory under `/tmp` to keep each sidecar socket inside its profile's `run` directory. No shell environment override is needed.

A missing view fails the journey and blocks later steps in its group. Independent groups can run only after cleanup succeeds. Lost isolation, refused input and unconfirmed cleanup stop the entire run. On normal teardown the runner signals the app alone, checks that the sidecar exits, then reclaims the owned process group and profile.

- The daemon proof is `.solir-verify-evidence/<timestamp>-<pid>/summary.json`.
- Desktop evidence lives in `.solir-verify-evidence/cua-<timestamp>-<pid>/`. Each journey records its duration, assertions and screenshot paths. Every screenshot needs a valid PNG and a corresponding accessibility snapshot in its group.
- The runner updates `cua-desktop-pending.json` during execution. It publishes `cua-desktop-summary.json` only after all journeys, evidence checks, owned process cleanup, driver lease release and macOS display removal succeed.
- A successful selection writes `cua-desktop-focused.json` even when it selects all names. A failed or blocked run writes `cua-desktop-failure.json` when cleanup can finalize the report. Pending files and standalone captures cannot certify success.
