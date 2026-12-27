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
| `QUALITY_BASE=<full-commit> make -j3 check-ci` | Reproduce daily push and PR checks against a known base |
| `node scripts/workflow.mjs feature` | Run focused tests before handoff |
| `node scripts/workflow.mjs models` | Verify affected formal boundaries |
| `make check-workflow` | Exercise product review, evidence and verification routing |
| `make check-gate` | Once per integrated candidate for Go, Stave, Tauri, Rust and Swift |
| `make check-deep` | Release audit with all formal models, NilAway, hygiene and packaging |
| `make check-nightly` | Scheduled audit including full Race and Fuzz |
| `make test-e2e` | Exercise the daemon and host handshake in a temporary home |

Solir Quick CI targets one minute from workflow creation to completion. Two jobs must pass. One runs the Go and Protobuf guards and their self-tests. The other checks the diff, web and native source policy, and workflow contracts in parallel. A new branch uses its common ancestor with the default branch. An independent root uses the empty tree. A missing nonzero base must be fetched successfully.

Solir Integration runs for an approved PR, auto-merge request or merge queue candidate. Before merging, confirm the result covers the current candidate. For a branch without a matching event, run `gh workflow run integration.yml --ref <branch>`. A manual run checks all models. Releases require the deep audit before packaging. Nightly runs add race detection and timed fuzzing.

The complete gate requires the macOS and Rust toolchains. Formal checks use Java, TLC and Lean 4. Set `TLA2TOOLS_JAR` and `LEAN_BIN` if the tools are outside the locations in the Makefile.

Use the Node version in `.node-version` and Go version in `go.mod`. Install the integration gate's reachability checker with `go install golang.org/x/tools/cmd/deadcode@v0.51.0`. The isolated runner copies the executable into its temporary tools directory.

## Review architecture changes

Run `pnpm check` for the web and architecture checks. The workspace uses the locally locked Vite+ CLI. Use `pnpm dev`, `pnpm build`, `pnpm exec vp test run` and `pnpm exec vp run --no-cache check:stave`. The gate keeps explicit TypeScript checks on all six workspaces and the Solir lint plugin self-test. Both demo and embedded builds are required.

- `pnpm quality:unused` checks unused files, exports, types and dependencies with Knip. The entry list covers test files, injected browser scripts and build aliases. Buf loads the protobuf generator, Vite loads the React compiler by name and the stylesheet imports Tailwind. Go reachability starts at `./cmd/...` for the current platform.
- `pnpm quality:policy` runs the Go guard, the TypeScript compiler API and the Rust, Swift and Kotlin parsers. Inspect rule IDs, locations and coverage in `.solir-verify-evidence/quality/policy.json`. A parse error or an incomplete scan blocks the check. Production JS and TS tools also follow the branch and ternary rules. Generated code, test fixtures and the vendored liquid-glass implementation have separate coverage. Go tests still enforce deterministic waits. See [deadlines and receipts](docs/architecture.md#deadlines-and-receipts).
- `pnpm codegen:check` uses Go to read configuration labels and descriptions from the built-in plugin catalog. This includes keys composed from regional prefixes. The focused workflow runs the localization check when plugin catalog sources or their auditor change.
- `pnpm quality:architecture` validates dependency-cruiser rules and compares the working tree against [the inventory](deps/quality.json). Review locations in `.solir-verify-evidence/quality/architecture.json`. The report contains paths and metrics without source fragments.
- jscpd compares production Go, TypeScript, JavaScript, Kotlin, Swift and Rust across the source roots at 50 tokens and five lines. The production filter skips generated bindings, conventional test paths and build outputs. `inventory.files` counts paths once. `inventory.compared` deduplicates embedded languages such as JavaScript in TSX. `summary.sources` counts jscpd language entries. The scanner must account for every input of at least five lines. Shorter files remain in the size check.
- Both the gate and `pnpm quality:baseline` reject **any** duplicate block or file above 500 effective lines. An effective line is nonblank after trimming and does not start with `//`. Retire old inventory entries only after the code is clean. Review the updated module statistics in the diff. CI also measures duplicated lines in added production code against a 3% ceiling, counting overlapping ranges once. Replay with `QUALITY_BASE=$(git rev-parse HEAD) pnpm quality:architecture` or supply the PR base SHA.
- The web inventory covers `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts` and `.cts`. The dependency graph uses these same extensions in packages and Canvas sources. Type declarations stay outside the production inventory.
- The source policy, clone and size checks, dependency rules and architecture budgets run before any baseline write. `pnpm quality:baseline` tightens the inventory after a verified cleanup. On CI, `QUALITY_BASE` also checks the proposed graph against the base revision when that revision contains the inventory. Editing the current budget alone cannot authorize a regression.
- `graphs.web.layers` measures all six directions among Stave controllers, intents and state. The gate rejects increases in direct runtime imports, direct type-only imports, distinct runtime-reachable file pairs or source files reaching the target. A pair reached through multiple paths counts once. See the [Stave boundaries](docs/architecture.md#stave-boundaries).
- `pnpm quality:history` needs full Git history. It uses up to 200 non-merge commits touching source roots and fixes the eligible paths at committed HEAD. A commit counts once per directory. The main sample excludes commits touching more than 20 current production directories. The ranking requires three shared commits and divides shared changes by the union of changes to either directory. `history.stave` reports the three pairs, their denominators and files that frequently change across layers. `includingRetiredAndBroad` repeats the Stave analysis with historical production paths and broad commits included. The report omits commit messages and author names. Nightly CI archives it.
- To measure changes after a refactor, run `QUALITY_SINCE=<full-ancestor-sha> pnpm quality:history` with the landed refactor as the exclusive lower bound. An empty denominator gives `null`. Compare cohorts with their sample sizes and check the actual import graph before attributing a trend to the refactor.

### Read the dependency matrix

Each node is a source directory. A row points from an importer to its dependencies. The Go graph includes platform variants. The web graph includes resolved TypeScript runtime and type imports. Direct fan-in and fan-out count adjacent directories. Visibility includes indirect paths and the diagonal. A node's VFI counts rows that reach it and its VFO counts columns it reaches. Propagation cost is the number of reachable ordered pairs divided by the square of the node count. The report lists mutually reachable groups of at least two nodes and the largest group's share of the graph. Aggregating a file DAG by directory can introduce a cycle.

These measures draw on [Sturtevant's MIT study of architectural complexity](https://dspace.mit.edu/entities/publication/ebd0af23-ad35-4dee-995e-47f09e8bbc3e) and [Baldwin, MacCormack and Rusnak on mapping system architecture](https://www.hbs.edu/ris/Publication%20Files/13-093_3011858c-cd52-494b-b58b-f46af7331e85.pdf). Solir sets the following limits locally. Clone matching and historical co-changes provide separate evidence.

- Reject an increase in propagation cost on the full graph or among directories common to both snapshots. Compute reachability before restricting the endpoints to common names, so routing an existing dependency through a new directory still counts. The comparison uses integer pair counts before rounding. Review moves and deletions alongside the matched node count.
- Reject new mutual dependencies, including enlargements of existing cyclic groups. Inspect the VFI and VFO deltas in `architecture.comparison` to find the affected callers and dependencies.
- Reject a new directory above 5,000 effective lines or ten outgoing dependencies. For a directory still over either limit, cap lines at the larger of its recorded size and 5,000. Keep direct fan-out and matched VFO at or below their recorded values. Keep the shared-import score at or above its recorded value.
- Shared imports estimate cohesion using mean pairwise Jaccard similarity across file import sets. An empty union contributes zero. A single file has no pair score. Verify responsibilities and callers when judging a split.

The initial scan on `dff06cd` reported 192 clone pairs and 2,259 duplicated lines. After the first three fixes, 1,100 production files contained 189 clone pairs, 2,095 duplicated lines and 50 files over the limit. After that backlog was cleared, the pre-policy inventory measured 268 reachable pairs across 35 Go directories and 413 across 30 web directories. Use those specific graphs when comparing the boundary changes.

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
