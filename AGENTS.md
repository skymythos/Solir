# Solir product and engineering contract

All agents, runtimes and delegates follow [one workflow](docs/workflow.md). Read it before planning. A narrower user request limits the stage. The lead owns design quality, evidence and integration. Delegation never expands scope or authority.

## Before planning tasks

For every code change apply [technical design](docs/workflow.md#technical-design-before-task-breakdown) and [architecture taste](.agents/skills/solir-architecture-taste/SKILL.md) in the first proposal, before a roadmap, decomposition, delegation or edits. Start with a real operation, its model, owner, blast radius and proof. For shared or risky work show current and proposed traces, module contracts and lifetimes, failure containment, cost, rollback and an unaffected control. Assess the entire change before splitting it. A settled outcome skips repeat approval only. Local repairs can fit in one sentence.

For a substantial proposal use [solution design](.agents/skills/solir-solution-design/SKILL.md). Present the reasoning and complete recommendation inline. Follow [agent runtime](.agents/skills/solir-agent-runtime/SKILL.md) for provider execution and [agent identity](.agents/skills/solir-agent-identity/SKILL.md) for login, renewal and project access. Choose by the user operation even before paths are known. A review digest alone cannot establish that the user saw the plan.

## Proactive delegation

After the technical assessment, [choose parallel work](docs/workflow.md#choose-parallel-work) without waiting for a separate swarm request. When permitted, the lead should proactively spawn subagents for independent work that saves time or improves coverage enough to justify the extra tokens. Keep small or dependent tasks local. Keep the critical path moving while workers run.

Start with one or two narrowly scoped workers. Use at most **12 concurrent subagents per session**, excluding the lead. Respect lower user and runtime limits, count existing workers and never delegate recursively. Only the lead assigns work, settles shared contracts and integrates results. A request to work solo overrides this default.

## Before implementation

The current product page is the only UI source for [feature previews](docs/workflow.md#preview-the-current-page). This includes quick GIFs and side-by-side options. Capture it first, change its actual components in isolation, and record the same page again. Never recreate the shell from a prior prototype, HTML mock, screenshot or design export.

1. Say which user moment, choice and payoff will change. Classify as analysis, exact, fix, prototype, style, design or architecture. Analysis stays read-only. Carry out precise, settled requests and reproducible fixes without asking again. Keep prototypes isolated.
2. For a new product decision, follow [product design](.agents/skills/solir-product-design/SKILL.md). Inspect the current path, compare two relevant experiences, present the entire journey inline and recommend one direction. Include cancellation, re-entry, failure and the user's visible proof of success. Own the critique. Only the user can decide a genuinely unresolved tradeoff. Bind that decision to the reviewed version before dispatch or implementation.
3. For interrupted or competing actions use [interaction state](.agents/skills/solir-interaction-state/SKILL.md). Specify the sole writer, commit point, stale replies and recovery before implementing. Try removing the proposed abstraction. Reuse the current owner when possible.
4. Follow [swarm](.agents/skills/solir-swarm-stage/SKILL.md) for delegated work. Give each worker a bounded question or disjoint write paths, exclusions, authority and remaining checks. Workers run scoped quick checks only. For product work use the same local product record for review, dispatch, implementation and delivery. Before delegating product changes run `pnpm product:check dispatch <task> -- <paths>`. Every product implementer runs `pnpm product:check implement <task> -- <paths>` and checks the version against the brief.

## Desktop isolation

Run UI tests and recordings on a [private virtual display](docs/workflow.md#desktop-isolation) through the verification harness. Keep the user's cursor, keyboard, focus, clipboard and windows untouched. Stop on unavailable isolation or refused background input. This applies to quick GIFs, retries and delegated work.

## Verification budget

- Use `node scripts/workflow.mjs plan -- <paths>` for a read-only plan. Before parallel or dirty-tree edits use `start <task> -- <paths>`. After editing run `changed --since <task> -- <paths>`. In a clean single-task checkout `make check-fast` checks the changed paths. Regenerate with `make fix` for schema, generated data or Go dependency changes in scope.
- The lead runs the smallest relevant `feature` checks and [experience verification](.agents/skills/verify-solir/SKILL.md). Use the [formal map](.agents/skills/verify-solir-formal/SKILL.md) and run affected models for changed transitions, control, protocol, trust, sandbox, PTY and localization. No unrelated models for cosmetic changes.
- Integration uses `make check-gate` once on the combined candidate. Release uses `make check-deep`. Full Race and timed Fuzz run in `make check-nightly`. A routine edit, sync, commit or worker task never triggers those audits. Target concurrency diagnostics only for a relevant risk.
- Report scope, observations, commands, elapsed time, failures and remaining gaps. A timeout or missing tool is incomplete. Product approval, local command consent, trust grants, merge and publication are distinct. Preserve fail-closed checks and never silently expand permissions.

## Non-Negotiable Rules ("Fix Root Causes")

- **English-Only Repository & Commits (Zero CJK)**: All commit messages MUST use idiomatic English Conventional Commits (`feat(scope): ...`, `fix(scope): ...`). Zero Chinese/CJK characters are permitted anywhere in source code, comments, tests, specs, scripts, or docs—the ONLY allowed place for Chinese text is `packages/i18n/locales/zh-CN/*.json` (and generated i18n lookup tables compiled directly from it), enforced by `scripts/solir-go-guard.go` and `scripts/check-i18n.mjs` Gate 4.
- **Zero Prose Comments in Hand-Written Code**: Do not write explanatory comments (`//`, `/* */`, `#`) in hand-written Go, TS, JS, Swift, Rust, or test code—make logic self-documenting via crisp names and small functions (keep only syntax-required generated headers or formal spec delimiters).
- **Zero Escape Hatches**: Never insert `//nolint`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, or `oxlint-disable` in hand-written code. If a rule misfires, fix the underlying code or propose a global rule change in `.golangci.yml` / `.oxlintrc.json`.
- **Zero Silent Discards in `solird`**: Do not drop errors with `_ = call(...)` outside `defer` cleanup in `internal/{auth,bus,clef,daemon,localenv,maas,sandbox,supervisor,tools}`.
- **Sandbox Execution Boundary**: Never import `"os/exec"` outside the explicit allowlist in `scripts/solir-go-guard.go`. Route agent execution through `internal/sandbox`.
- **Deterministic Go Tests**: Never write bare `time.Sleep(...)` in `*_test.go`. Use Go 1.26 `testing/synctest` (where bubble-clock `time.Sleep` is deterministic) or channel synchronization.
- **No Unverified Protobuf Scrubbing**: Never run raw byte replacement on marshaled Protobuf wire bytes; scrub via `SecretScrubber.ScrubProto` before `proto.Marshal`.
- **Guard Clauses & Flat Control Flow**: Exit early with guard clauses—never write redundant `else` after `return`/`continue`/`break` or deeply nested blocks. Enforced statically at `max-depth <= 2` + `no-else-return` in TS (`.oxlintrc.json`) and `max-depth <= 3` + `guard-clause-else` + `revive`/`nestif` in Go (`scripts/solir-go-guard.go`, `.golangci.yml`).
- **Strict No-Ternary Policy**: Do not write ternary expressions (`cond ? a : b`) in hand-written code (logic or JSX)—use guard clauses, exhaustive `Record`/map lookup tables, or small helper functions. Enforced by `stave/no-logic-ternary`, `eslint/no-nested-ternary`, and `no-unneeded-ternary` (`scripts/oxlint-stave-plugin.mjs`, `.oxlintrc.json`).
- **Parse, Don't Validate (Boundary Validation)**: Parse, normalize, and validate untrusted inputs once at the outermost entry boundary into an immutable typed value (e.g. `validatedMainInput` in `internal/projects/manager.go`, `parseBlockEnvelopePayload` in `packages/stave/src/state/store.ts`), then pass the parsed type to level 2/3 helpers so inner functions do not repeat `TrimSpace`, empty checks, or `typeof` guards. **Defense-in-Depth Exception**: security trust boundaries (`internal/{sandbox,auth,bus,clef}`) retain independent invariant assertions regardless of caller validation.

## Escalation Rule (Poteto Pyramid)

Whenever a bug or review comment recurs, **do not just add another bullet to this file**. Encode the invariant directly into:
1. Types / package layout (`proto/`, `packages/native-spec/`, `internal/sandbox/`)
2. Static guards (`scripts/solir-go-guard.go`, `.golangci.yml`, `.oxlintrc.json`, `.dependency-cruiser.cjs`)
3. Runtime/formal verification (`testing/synctest`, `goleak`, `Fuzz*`, `formal/`)
