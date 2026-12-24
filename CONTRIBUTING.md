# Contributing to Solir

Start with the [build instructions](README.md), [architecture](docs/architecture.md) and [repository rules](AGENTS.md).

## Change the owning layer

- Define Clef messages in `proto/solir/clef/v1`. Change the Go handler, Stave controller and callers together. Generate the Go and TypeScript bindings with `make fix`.
- Put runtime behavior in `internal/runtime/adapters` and route process execution through `internal/sandbox`.
- Add client actions in `packages/stave/src/intents` and their handlers in `packages/stave/src/controllers`. Keep rendering and DOM interactions in `packages/ui-react`.
- Change host contracts in `packages/native-spec` and implement capabilities in the host that provides them. Use the [native component guide](docs/native-components.md) to check the boundary.
- Add translated strings to the [shared catalogs](docs/i18n-architecture.md). Keep source, tests, documentation and commit messages in English.

## Choose the smallest evidence

Follow [the product and verification workflow](docs/workflow.md) before implementation. Reproduce a regression in the owning layer. Use channel synchronization or `testing/synctest` for concurrent Go tests.

| Command | When to run it |
| --- | --- |
| `node scripts/workflow.mjs plan -- <paths>` | Before editing to identify affected checks |
| `make fix` | When regenerating bindings or dependencies, within the assigned scope |
| `make check-fast` | Check changed files after an edit |
| `node scripts/workflow.mjs feature` | Run focused tests before handoff |
| `node scripts/workflow.mjs models` | Verify affected formal boundaries |
| `make check-workflow` | Exercise product review, evidence and verification routing |
| `make check-gate` | Once per integrated candidate for Go, Stave, Tauri, Rust and Swift |
| `make check-deep` | Release audit with all formal models, NilAway, hygiene and packaging |
| `make check-nightly` | Scheduled audit including full Race and Fuzz |
| `make test-e2e` | Exercise the daemon and host handshake in a temporary home |

The complete gate requires the macOS and Rust toolchains. Formal checks use Java, TLC and Lean 4. Set `TLA2TOOLS_JAR` and `LEAN_BIN` if the tools are outside the locations in the Makefile.

Install the reachability checker with `go install golang.org/x/tools/cmd/deadcode@latest` before running the deep audit.

## Verify ACP clients with local Magpie

On macOS, put Magpie and the clients you want to test on your path. To select specific installations, set `SOLIR_QWEN_BIN`, `SOLIR_GROK_BIN` or `SOLIR_DSH_BIN`. Run these checks from the repository root.

```sh
node scripts/verify-magpie-acp.mjs
node scripts/verify-magpie-acp.mjs qwen grok
node scripts/verify-magpie-acp.mjs --questions
```

The default check sends two messages through the local Clef connection for each of Qwen Code, Grok Build and DeepSeek Harness. It closes the client between turns and verifies the streaming requests, replies, completion events and native session recovery. The second turn must include one copy of the first message and its reply. Pass client names to select a subset.

With `--questions`, Qwen and Grok each ask one multiple-choice question. The check selects two of three options and verifies the exact choices received by the model fixture.

Magpie uses a temporary home, loopback ports and a local streaming fixture. Account discovery and keychain access are off. The test profiles disable background memory extraction, prompt suggestions and summaries where supported. Qwen usage statistics, catalog refresh and automatic updates are also off. The checks leave personal settings alone and require no subscription. They verify transport and client behavior only.

## Test a Coordinator delivery

On macOS, `bash scripts/solir-magpie.sh` starts the Tauri client with a private quality runner for this checkout. It requires Claude Code, Codex, Magpie and an existing Codex login. The launcher imports an access-only copy into a temporary home and removes that home on exit. Keep port 3425 free.

Use this workflow only for trusted development code. Review the proposed command and native execution scope before sending. The read-only verification checkout has no installed packages. Keep `scripts.verify` dependency-free. The required second stage overlays the candidate on non-overlapping local sources and uses the installed dependencies. Go tests and Swift tests execute with your account permissions in a temporary checkout. Static analysis, client tests, Rust and affected formal checks run separately under Seatbelt. See `.solir-verify-evidence/quality/<commit>.log` for full output.

A changed target, changed verification command or changed local source snapshot invalidates confirmation. Use `/verify <branch>` in the Coordinator to run a fresh review and verification.

Use an English Conventional Commit subject. Describe changed behavior and include verification results in the pull request.
