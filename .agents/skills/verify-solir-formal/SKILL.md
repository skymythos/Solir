---
name: verify-solir-formal
description: >-
  Formal verification and anti-drift maintenance skill for Solir's TLA+ specifications
  (ClefSync.tla, SolirI18nOta.tla) and Lean 4 proofs (SolirI18nProofs.lean). Use whenever
  modifying Clef RPC ordering, Ed25519 approval signing, two-tier trust policy, sandbox
  protected paths, or cross-surface i18n OTA/clock synchronization so specs never drift
  into proving code that no longer exists.
---

# Verify Solir Formal (Model-to-Code Grounding & Anti-Drift)

Follow the [scope budget](../../../docs/workflow.md). A proof only covers its stated model. Workers identify the model impact and send the shortest counterexample to the lead. The lead runs relevant checks once on integration.

## 1. When to Activate

Activate this skill BEFORE finishing any change touching:
* **Clef Control Plane, Trust & PTY**: `internal/clef/{gateway,trust_policy,middleware,handlers_maas,handlers_pty,handlers_workspace}.go`, `internal/auth/signing.go`, `internal/pty/`, `packages/stave/src/controllers/sync*.ts`, `proto/solir/clef/v1/{wire,approvals,ops,workspace}.proto`
* **Sandbox & Computer-Use Boundary**: `internal/sandbox/{policy,driver_darwin,driver_linux,proxy}.go`, `internal/clef/computer_use.go`
* **Cross-Surface i18n OTA & Orthogonal Clocks**: `packages/i18n/`, `apps/desktop/src-tauri/src/i18n_store.rs`, `scripts/generate-i18n.mjs`

## 2. Anti-Drift Audit (Before Running Checkers)

Read [references/code-to-spec-map.md](./references/code-to-spec-map.md) and answer three questions for every modified symbol:
1. **Did a state transition or guard condition change?** (e.g., new `ClefOp` trust tier, new approval status, new protected path category, new i18n clock field)
2. **Does the corresponding `.tla` action or `.lean` definition still faithfully model the production code?**
   * If NO: update the `.tla` / `.lean` model and its invariants FIRST so the model reflects reality, not history.
3. **Should a new security invariant be encoded?** (e.g., `TrustTierEnforcement` whenever transport privilege boundaries expand).

## 3. Model selection and parity

Use `node scripts/workflow.mjs plan -- <paths>` to inspect the path suggestions. Check semantic changes manually against the map. Use `models -- <paths>` for affected models or explicitly run the relevant target for indirect changes. Run `make check-formal` for the complete set on release, Nightly or explicit full proof requests.

| Target | Scope and limits |
| --- | --- |
| `make model-clef` | ClefSync TLC and ClefInvariants Lean. Check synchronization, trust, privilege and execution guards. VerifiedMerge takes review, passing and freshness flags as inputs. It does not prove receipt ordering. |
| `make model-coordination` | CoordinationWave TLC. Covers bounded concurrency, disjoint pending/completed reports and wakeup limits. It does not prove progress through final merge. |
| `make model-i18n` | SolirI18nOta TLC and SolirI18nProofs Lean. Check catalog, clock and security-surface changes. |

Start with the prohibited outcome and the conditions for progress. Model both competing orders, late observations, revocation, retries and restart. Make triggers reachable. Preserve fairness and partition assumptions. Do not assume the conclusion. Compare model decisions to actual Go/TS transitions on shared fixtures. Keep the shortest failing trace as a regression with the same journey ID. Check the two visible outcomes independently.

## 4. Evidence

Report actual targets, bounds, properties, distinct states, TLC verdict and Lean exit status where applicable. Check for unfinished proofs and new axioms. Missing tools or an incomplete proof are gaps. Never claim implementation equivalence from a green model alone.
