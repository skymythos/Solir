# Solir Agent Engineering & Verification Contract

This repository enforces deterministic quality via the **Poteto Pyramid** (`Codebase -> Static Analysis -> Verification -> Prose -> Human Review`) and Google Tricorder's low-false-positive discipline.

## Mandatory Inner Loop ("Prove It Works")

1. **Auto-fix mechanical drift**: run `make fix` after formatting, Protobuf/i18n schema edits, or Go dependency changes.
2. **After every edit**: run `make check-fast` (target `<10s`) to catch formatting, `go vet`, AST invariants, TS lint/types, and `testing/synctest` concurrency regressions immediately.
3. **Before finishing any task, stage, or PR**: run `make check-gate` (target `<45s`) and `make check-formal` (fail-closed TLC + Lean 4 whenever control plane, trust, sandbox, PTY, or i18n changes) and verify 0 warnings / 0 errors across Go, TypeScript/Stave/Electron, Rust, and Swift.
4. **Before releases or deep protocol/sandbox refactors**: run `make check-deep` (`NilAway`, TLA+, Lean 4, time-boxed `go test -fuzz`, `deadcode`, `go fix -diff`).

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
