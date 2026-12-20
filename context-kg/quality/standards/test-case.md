---
type: Test Case Standard
title: Solir Test Case Coding & Verification Standard
description: Defines Solir's Test Case ID convention, required fields, deterministic Go/UI rules, formal verification anti-drift, and live evidence contract.
tags: [quality, standard, test-case, synctest, profiler, formal, verify-solir]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: agents-md
    resource: ../../../AGENTS.md
    title: Solir Agent Engineering & Verification Contract
  - id: makefile
    resource: ../../../Makefile
    title: Repository Verification Targets
  - id: verify-solir-skill
    resource: ../../../.agents/skills/verify-solir/SKILL.md
    title: Live Verification Runbook
---

# Solir Test Case Coding & Verification Standard

## 1. Scope & Concept Granularity

- Each independently evolvable verification scenario or tightly coupled parameter group lives as one `type: Test Case` concept under `context-kg/quality/test-cases/`.
- Test Case concepts express **what must be verified**; automated test files express **how it executes**. Link test file paths and function names instead of copying test implementations.

## 2. ID Format & Naming

- **Case ID**: `TC-<DOMAIN>-<NNN>` (for example `TC-CLEF-001`, `TC-EXEC-002`, `TC-NATIVE-003`).
- **Filename**: Lowercase kebab-case prefixed with `tc-` (`tc-clef-trust-and-secrets.md`).

## 3. Mandatory Fields per Test Case

Every `type: Test Case` concept must specify:

1. **Goal / Requirement Link**: Linked architecture, ADR, contract, or invariant (`INV-01`–`INV-13`).
2. **Scope**: Affected surfaces (`solird`, `slr`, `apps/desktop`, `apps/ios`, `apps/android`, `@solir/stave`, `crates/`).
3. **Preconditions**: Required build targets, isolated temp `SOLIR_HOME`, or mock fixtures.
4. **Inputs / Steps**: Ordered verification steps.
5. **Expected Results**: Unambiguous pass criteria.
6. **Boundary Variants**: Adversarial, permission-denied, malformed, or crash/EOF cases.
7. **Automation Mapping & Evidence Status**: `verified` (only when backed by actual passing execution evidence), `planned`, `manual`, or `uncovered`, referencing exact test files or live probe scripts.

## 4. Executable Verification Rules

- **Go Determinism**: Zero bare `time.Sleep(...)` in `*_test.go`; use Go `testing/synctest` or channel synchronization (enforced by `scripts/solir-go-guard.go`).
- **UI Render Determinism**: Streaming token updates must trigger 0 historical block re-renders (`React.Profiler` assertion in `packages/ui-react/src/__tests__/stave.profiler.test.tsx`).
- **Formal Anti-Drift (`make check-formal`)**: Fail-closed TLC (`ClefSync.tla`, `CoordinationWave.tla`, `SolirI18nOta.tla`) and Lean 4 (`ClefInvariants.lean`, `SolirI18nProofs.lean`, 0 `sorry`, standard axioms only) whenever control plane, trust, sandbox, PTY, or i18n changes.
- **Live End-to-End Proof (`verify-solir`)**: Runtime, bridge, sandbox, and trust changes require running `.agents/skills/verify-solir/scripts/prove-solird-live.sh` and preserving timestamped evidence under `.solir-verify-evidence/<run-id>/`.

## 5. Lifecycle Reconciliation

When a product rule, protocol RPC, or invariant changes, reconcile its linked `Test Case` concept and automated tests in the same change. Delete obsolete cases with zero regression, migration, or audit value rather than keeping stale tombstones.

## Related Concepts

- [Code Design Standard](/technical/standards/code-design.md)
- [TC-CLEF-001 Clef Trust & Secrets](/quality/test-cases/tc-clef-trust-and-secrets.md)
- [TC-EXEC-002 Execution Environments & SSH Proxy](/quality/test-cases/tc-execution-environments-and-ssh-proxy.md)
- [TC-NATIVE-003 Native Bridge & i18n OTA](/quality/test-cases/tc-native-bridge-and-i18n-ota.md)
