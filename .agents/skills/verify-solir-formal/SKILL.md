---
name: verify-solir-formal
description: >-
  Formal verification and anti-drift maintenance skill for Solir's TLA+ specifications
  (ClefSync.tla, CoordinationWave.tla, SolirI18nOta.tla) and Lean 4 proofs (SolirI18nProofs.lean, ClefInvariants.lean). Use whenever
  modifying Clef RPC ordering, Ed25519 approval signing, 3-tier trust policy, sandbox
  protected paths, or cross-surface i18n OTA/clock synchronization so specs never drift
  into proving code that no longer exists.
---

# Verify Solir Formal (Model-to-Code Grounding & Anti-Drift)

Unit tests check the cases a human remembered to write; TLA+ and Lean 4 exhaustively check
every reachable state in the model. The single biggest failure mode of formal verification is
**spec drift**: changing production Go/TS/Rust state machines while leaving old `.tla`/`.lean`
files green against behavior that no longer exists.

## 1. When to Activate

Activate this skill BEFORE finishing any change touching:
* **Clef Control Plane, Trust & PTY**: `internal/clef/{gateway,trust_policy,middleware,handlers_maas,handlers_pty,handlers_workspace}.go`, `internal/auth/signing.go`, `internal/pty/`, `packages/stave/src/controllers/sync*.ts`, `proto/solir/clef/v1/{wire,approvals,ops,workspace}.proto`
* **Sandbox & Computer-Use Boundary**: `internal/sandbox/{policy,driver_darwin,driver_linux,proxy}.go`, `internal/computeruse/`
* **Cross-Surface i18n OTA & Orthogonal Clocks**: `packages/i18n/`, `apps/desktop/src-tauri/src/i18n_store.rs`, `apps/ios/Sources/SolirIOS/SolirIOSI18nStore.swift`, `scripts/generate-i18n.mjs`

## 2. Anti-Drift Audit (Before Running Checkers)

Read [references/code-to-spec-map.md](./references/code-to-spec-map.md) and answer three questions for every modified symbol:
1. **Did a state transition or guard condition change?** (e.g., new `ClefOp` trust tier, new approval status, new protected path category, new i18n clock field)
2. **Does the corresponding `.tla` action or `.lean` definition still faithfully model the production code?**
   * If NO: update the `.tla` / `.lean` model and its invariants FIRST so the model reflects reality, not history.
3. **Should a new security invariant be encoded?** (e.g., `TrustTierEnforcement` whenever transport privilege boundaries expand).

## 3. Run Formal Checkers

Execute the unified Make target:

```bash
make check-formal
```

What this runs (fail-closed: exits non-zero if `tla2tools.jar` or `lean` is missing):
1. **TLC on `formal/clef/ClefSync.tla`** (`ClefSync.cfg`):
   * Invariants: `TypeOK`, `CausalMonotonicity`, `NoUnsignedApproval`, `ProtectedPathsBlocked`, `NoSecretOverClefRPC`, `NoPlaintextSecretOnDisk`, `TrustTierEnforcement`, `EpochFencedCausalSync`
   * Liveness property: `EventualSync`
2. **TLC on `formal/clef/CoordinationWave.tla`** (`CoordinationWave.cfg`):
   * Coordination wave invariants across parallel threads.
3. **TLC on `formal/i18n/SolirI18nOta.tla`** (`SolirI18nOta.cfg`):
   * Invariants: `TypeOK`, `Inv_NoIndexShiftOrOOB`, `Inv_NoStaleKvResurrection`, `Inv_EpochAndSourceCoherence`, `Inv_SecuritySurfaceAlwaysDefined`, `Inv_LamportPrefBounds`
   * Liveness property: `Liveness_CrossSurfaceConvergence`
4. **Lean 4 kernel check on `formal/i18n/SolirI18nProofs.lean`**:
   * Machine-checked proofs of all 8 theorems (0 `sorry`, standard axioms only).
5. **Lean 4 kernel check on `formal/clef/ClefInvariants.lean`**:
   * Machine-checked proofs of all 11+ Clef security, discovery, computer-use, PTY, and epoch-fenced causal sync theorems (0 `sorry`, `#print axioms` verified free of custom axioms).

## 4. Reporting Evidence

Record exact distinct-state counts and zero-error lines from both TLC specs plus Lean 4 exit code `0` for both `.lean` files in your summary or `.solir-verify-evidence/<run-id>/formal.log`. Whenever adding PTY ops (`CLEF_OP_PTY_*`), Host-Shell isolation, `CLEF_OP_WORKTREE_*`, or `CLEF_OP_WORKSPACE_TAB_*`, update `ClefSync.tla`, `ClefInvariants.lean`, and `code-to-spec-map.md` in the same stage.
