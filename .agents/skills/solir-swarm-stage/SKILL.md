---
name: solir-swarm-stage
description: Coordinate authorized multi-agent work on one reviewed Solir journey with disjoint ownership and a shared verification budget.
---

# Coordinated delivery

Follow [the repository workflow](../../../docs/workflow.md). A milestone does not imply permission to spawn workers, switch branches, reset, merge or push.

1. Before task breakdown the lead presents [one system plan](../../../docs/workflow.md#technical-design-before-task-breakdown) across all affected owners, including shared effects on unchanged consumers. The lead inspects the working tree, records the original base and scopes with `node scripts/workflow.mjs start <task> -- <paths>` and assigns disjoint files, including generated artifacts, moves and deletions. Isolate overlapping writes. Keep unrelated edits intact.
2. Use one accountable lead and one product record per decision. Review any new decision first. Run `product:check dispatch` with the actual delegated paths. Check that each assigned path belongs to the planned module and include the shared contract, cost bound, failure case and unchanged control. A worker brief carries the phase, record version, scenario IDs, current authority, owned paths, exclusions, dependencies, quick-check command and gaps. An isolated worker receives only the necessary brief and approved references.
3. Land shared contracts before dependent clients. Each worker checks its own changes with `node scripts/workflow.mjs changed --since <task> -- <paths>` in the matching checkout. In a fresh isolated checkout create its own local baseline. No broad tests, builds, UI suites, proofs, network actions or indirect deep gates. Return changed paths, elapsed time, behavior, self-critique, risks and missing checks.
4. If a new dependency or effect appears, return it to the lead for replanning before expanding the work. The lead rejects scope drift, duplicate writers and conflicting assumptions before integration. Reconcile on one candidate, recheck the combined scope and select the smallest feature, model and experience checks. Keep model counterexamples and UX observations attached to the scenario. Integrate once. Reuse matching evidence only when its inputs, environment and required checks remain valid.
5. Return actionable failures to the owner. Keep blocked infrastructure separate. Check the exact reviewed candidate, target, worktree and verification policy before any authorized merge. A worker cannot approve its own design, grant privileges or publish.
