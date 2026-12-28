---
name: solir-swarm-stage
description: Coordinate independent Solir investigations and changes with an explicit concurrency budget, disjoint ownership and shared verification.
---

# Coordinated delivery

Follow [the parallel work decision](../../../docs/workflow.md#choose-parallel-work). The lead proactively delegates when permitted and beneficial. Workers never spawn other workers. Branch changes, resets, merges and pushes require their own authority.

1. Keep one accountable lead. Check open workers and remaining capacity before each assignment. State what each worker will return and what the lead will do concurrently. For read-only work, assign distinct questions, collect sources and gaps, then synthesize without creating records, baselines or edits.
2. Before parallel edits, present [one technical plan](../../../docs/workflow.md#technical-design-before-task-breakdown) across all affected owners. Inspect the working tree, record the original base and run `node scripts/workflow.mjs start <task> -- <paths>`. Assign disjoint paths including generated artifacts, moves and deletions. Preserve unrelated edits. Brief each worker on the contract, authority, exclusions, dependencies, cost bound, failure case, unchanged control and quick check. For product changes, review new decisions first, run `product:check dispatch` on each assignment and include the shared record version and scenario IDs. Each product implementer verifies that version with `product:check implement` before editing.
3. Land shared contracts before dependent clients. Each worker checks its own changes with `node scripts/workflow.mjs changed --since <task> -- <paths>` in the matching checkout. In a fresh isolated checkout create its own local baseline. No broad tests, builds, UI suites, proofs, network actions or indirect deep gates. Return changed paths, elapsed time, behavior, self-critique, risks and missing checks.
4. If a dependency or conflict appears, stop the affected assignment and return it to the lead. Confirm the previous writer stopped and inspect its diff before reassigning paths. The lead rejects stale results and scope drift, reconciles one candidate and selects the smallest feature, model and experience checks. Integrate once. Reuse matching evidence only when its inputs, environment and required checks remain valid.
5. Return actionable failures to the owner. Keep blocked infrastructure separate. Check the exact reviewed candidate, target, worktree and verification policy before any authorized merge. A worker cannot approve its own design, grant privileges or publish.
