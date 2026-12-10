---
name: solir-swarm-stage
description: >-
  Two-wave Swarm staged-delivery playbook for Solir milestones (Stage 2, Stage 3,
  and multi-surface refactors). Use whenever executing a multi-layer Solir stage
  with /swarm across Protobuf, Go solird, Static Guards, TLA+/Lean 4, Stave/UI,
  and Electron/native hosts.
---

# Solir Swarm Staged-Delivery Playbook

Use this workflow to deliver large multi-language Solir stages with zero merge conflicts,
zero spec drift, and first-pass gate verification.

## 1. Pre-Flight Sync (Before Any `swarm add`)

1. Run `git fetch origin && git status --short`.
2. Fast-forward `main` to `origin/main` BEFORE spawning `workspace:"share"` worktrees so no worker needs a mid-flight rebase.
3. Keep the swarm lean: kill completed research or prior-stage workers ONLY after landing their commits; never kill `monitor`.

## 2. Two-Wave Schema-First Topology (Zero File Overlap)

Assign strictly disjoint file paths in every worker brief:

- **Wave 1 (Parallel on `workspace:"share"`)**:
  1. **Kernel & Proto Worker**: owns `proto/solir/clef/v1/*.proto`, regenerated `internal/clef/pb/*` and `packages/protocol/src/generated/*`, `internal/**`, and Go `-race` integration tests. Must post exact wire, secret-key, and schema contracts in `[done]`.
  2. **Guards Worker**: owns `scripts/*`, `.oxlintrc.json`, and `package.json` guard scripts. Must run `--self-test` AND prove zero false negatives against pre-fix baseline violations before Wave 1 merge.
  3. **Formal Worker**: owns `formal/**/*.{tla,cfg,lean}`, `Makefile` `check-formal`, and `code-to-spec-map.md`. Must run real fail-closed `make check-formal` (TLC + Lean 4, 0 `sorry`, `#print axioms` clean).
- **Wave 1 Landing**:
  - Octopus-merge all Wave 1 commits into local `main` (expect 0 conflicts).
  - Only AFTER merge succeeds, `kill` Wave 1 workers.
- **Wave 2 (Parallel on `workspace:"share"` branched from merged `main`)**:
  - **Stave / UI / Electron Workers** start with the real regenerated Protobufs AND upgraded static guards already in place, with strictly disjoint ownership (e.g., `packages/{stave,ui-react,i18n,native-spec}` vs `apps/electron`).
  - Merge Wave 2 commits into `main`, then `kill` Wave 2 workers.

## 3. Mandatory Worker Brief Contract

Every author brief MUST state:
- Exact owned directories/files AND explicit forbidden files.
- Hard taste rules from `AGENTS.md`: English Conventional Commits, zero CJK outside `zh-CN/*.json`, zero prose comments in hand-written code, zero ternaries, guard clauses, L0-only input parsing, and zero escape hatches.
- Concrete pre-commit verification commands for that slice.

## 4. Independent Verification, Squash & Push

1. Wake `verifier` on `workspace:"inherit"` to run on merged `main`:
   - `make check-gate` (0 warnings / 0 errors across Go, TS/Stave/Electron, Rust, Swift)
   - `make check-formal` (exact TLC distinct-state counts + Lean 4 exit 0)
   - Live `verify-solir` (`prove-solird-live.sh`; for Stage 3 / UI milestones: real local screenshots + live local Codex ACP connectivity check)
   - Diff audit (`git diff <stage-base>..HEAD`) verifying 0 unauthorized CJK, 0 prose comments, 0 runtime ternaries, and 0 escape hatches.
2. Only after `verifier` posts `[done]`:
   - Squash stage commits (`git reset --soft <stage-base>`) into ONE clean English Conventional Commit, verify empty diff against the verified tree, and `git push origin main` when requested.
   - Post `[done] <summary>` (with no `@`) on the board so `monitor` goes quiet.
