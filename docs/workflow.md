# Solir product delivery

Start at [AGENTS.md](../AGENTS.md). One lead is accountable for the user journey and evidence, including work delegated to other runtimes. Keep product decisions in the conversation. Keep only accepted long-lived facts in [context-kg](../context-kg/index.md), executable properties in [formal](../formal) and transient frames, approvals and traces under the ignored `.solir-verify-evidence/`. No second runtime state store.

## Route the request

| Kind | First deliverable | Boundary |
| --- | --- | --- |
| analysis | Current behavior, evidence, options and recommendation | Read only. No record creation, implementation, prototype or verification runs |
| exact | Restate the specified result and affected surface | Plan the implementation and proceed within the authorized outcome |
| fix | Reproduction and established expected behavior | Cover the regression without reopening a settled decision |
| prototype | Isolated nonvisual experiment and disposal criteria | Only if explicitly requested, under `prototype/<task>/`. UI variants use the current page |
| style | Actual surface, anchor, board, keyframe, tokens, exclusions | A new visual direction is decided before multi-screen design |
| design | User moment, alternatives, full inline journey and recommendation | Wait for a decision on genuinely new choices before assigning or implementing |
| architecture | User scenario, writers, lifetimes, failure trace and removal test | Record the chosen boundary before implementation |

Split mixed requests at independent decisions. A precise repair can continue while a new interaction awaits a choice. A known outcome does not need a second approval. Routine documentation, tooling, maintenance and Git-only sync use the scoped engineering path directly. Never create dummy product records, synthesize consent or run paid tools to fill evidence fields.

## Technical design before task breakdown

The first planning response starts from one real use case. Show the user the current path, the proposed change and what could go wrong before listing tasks, estimates or files to edit. This applies to project roadmaps, explicit implementation requests, fixes, prototypes and delegated work. For analysis stay in chat. For engineering-only work use the same reasoning in the plan without creating a product record.

**Separate decision authority from engineering scope.** A precise request settles the product choice. The lead still designs its implementation. Resolve routine engineering choices directly. Only surface a material open tradeoff such as data leaving the device, a new recurring cost or a different user outcome. A technical plan does not require a separate round of approval.

### Choose depth once for the whole change

For a local, reversible change within one owner, one sentence can cover the model, writer, impact and test. For example, a scroll affordance reads the current viewport, the timeline owns it, sibling threads and the scroll offset stay unchanged, and a short upward wheel event followed by returning to the end verifies it.

Use a system plan for project planning, new workflows, shared interfaces, persistent data, concurrency, permissions, external effects, resource costs or multiple owners. Start with the complete scope, including migrations and deletions. Run `node scripts/workflow.mjs plan -- <paths>` after discovery. The path heuristic flags multiple code areas, broad roots and formal boundaries. It cannot discover indirect consumers. Promote a single-file change with `product:check init <task> <kind> --system -- <paths>` when the semantics warrant it. Design and architecture records already use system plans. Never shrink the assessment to the next file or delegate.

### Present the system plan in the first proposal

1. **Model the work.** Name the actor, intended outcome, non-goals, facts, identities, relations and invariants. Separate durable facts, derived views, transient input and irreversible effects. Explain what must remain true when a window closes or a runtime changes. Start with the [existing owners](architecture.md).
2. **Trace one operation twice.** Cite the current entry, caller, writer, storage or external effect and visible receipt with real symbols. Show before and proposed paths side by side, including one failure. Show the smallest call a new consumer would make. Keep batching, policy, retry and delivery behind their owner. Mark hypotheses and missing evidence.
3. **Assign responsibilities.** For each changed module name the fact it owns, interface, dependencies, exclusions, creation and disposal. Justify shared process state versus per-window, per-thread and per-run instances. State which pieces stay, change or disappear. Prefer an existing primitive and compare a library or platform capability when relevant. Try removing each new layer. Rehearse a fourth runtime or a second window.
4. **Model transitions and failure.** Show the commit point, rejection, duplicate, late reply, cancellation, restart and reconciliation. For competing actions draw the statechart with guards and effects. Use [interaction state](../.agents/skills/solir-interaction-state/SKILL.md) and the [formal map](../.agents/skills/verify-solir-formal/references/code-to-spec-map.md). Identify the actual property and model gap. Name a counterexample that must fail. Reserve TLC for relevant interleavings.
5. **Bound the blast radius.** Trace direct callers and indirect consumers through imports, intent handlers, generated contracts, event listeners, stored records, other windows, runtimes and clients. Cite evidence for each affected path and at least one neighbor that must not change. Estimate requests, bytes, tokens, disk and latency per action and at peak where relevant. State the assumptions, tolerable loss, backpressure, trust boundary and how to measure unknowns. Name what still works during failure and the rollback point.
6. **Decide how to prove it.** Agree on the observable pass condition, failure trace, unaffected control, cost check and rollback before splitting work. Order contracts and migration first, then one end-to-end slice, independent consumers and removal of the old path. Give each slice a writer, dependencies, exclusions and proof. Parallelize only disjoint writes with settled interfaces.

After implementation compare actual edits, downstream effects and measurements to the forecast. If another owner, cost or permission appears, pause that slice, revise the plan and rerun the affected checks. Keep the user decision when its scope and reviewed terms still apply. Never infer a new permission. Record the comparison in `outcome.impact` before sealing a system delivery.

### Choose parallel work

The lead actively looks for independent work after assessing the whole request and again when a shared dependency clears. Follow the user's scope and the host's delegation rules. When delegation is allowed and worthwhile, proceed without a separate prompt. The lead keeps the next blocking decision and integrates once.

| Situation | Lead action |
| --- | --- |
| Small change, one sequential investigation or a single shared writer | Work solo. Run independent local checks concurrently when that is sufficient. |
| Independent questions, such as comparing two implementations | Give each researcher a distinct question and ask for sources, failure cases and gaps. Analysis stays read-only. |
| Shared schema, generated files or overlapping write paths | Give the contract and generated outputs one writer. Resolve dependencies before assigning consumers. Independent read-only investigation can continue. |
| Several ready changes with stable interfaces | Start with one or two workers on disjoint paths while the lead handles another piece. Use the [swarm brief](../.agents/skills/solir-swarm-stage/SKILL.md) and the applicable product checks. |

The [project setting](../.codex/config.toml) caps concurrent Codex subagents at 12 per session, excluding the lead. Apply the same ceiling across workers from other runtimes in that session. Count all open workers, including waiting ones. For example, a host with four total slots, one lead and two open workers has room for one more. Respect lower user limits. When capacity is unavailable, continue locally.

Expand only while each extra assignment has a distinct result that justifies its context and review cost. Send targeted context, reuse a worker for follow-ups and retire idle workers. A concurrency cap does not bound cumulative tokens. Avoid repeated waves of the same analysis. If scope changes or the user pauses, stop affected workers, reconcile their actual edits and reject stale results before reassigning paths. Report the work split, evidence and unresolved risks when delegating.

`node scripts/workflow.mjs plan -- <paths>` gives a read-only starting point based on path ownership. Paths alone cannot establish independence, available slots or authority. The command never launches agents. For example, settle a Clef schema and generate its bindings together, then consider separate Go and Stave consumers while the lead checks compatibility.

### How a proposal reaches the user

Use [solution design](../.agents/skills/solir-solution-design/SKILL.md) for substantial architecture, product and migration proposals. Follow its domain links as soon as the question is known. A path hint may miss an indirect caller. Present the decision in the conversation before any optional artifact. Trace the same example through code, a failed attempt and recovery. Explain the first observable difference between alternatives, the cost and the smallest experiment that could reverse the recommendation. Distinguish a documented capability from a locally observed result and a proposed target. Simple questions and repairs stay short.

For scoped tracked source files, `workflow.mjs plan` also inspects added and removed lines against HEAD or the requested base for credential, delivery and worker signals. It emits advisory questions only. Untracked files, directory-only scopes and hash-only `--since` baselines rely on path routing. These hints never change the model or test selection.

For `architecture`, and for a product design with a separate system tradeoff (`design --system`), fill the generated `plan.solution` in the same record. Other system records can opt in by including that object. Analysis stays read-only. There is no extra sign-off or agent call. Keep older records intact. For a pre-upgrade architecture proposal, initialize a new ID, reuse verified facts, fill the new fields and review its new version. Never copy approval or delivery receipts across versions.

- Give the actual operation, smallest consumer call and rollback. Use unique lowercase IDs per list, starting with a letter and using letters, digits and hyphens.
- Give each piece of evidence a source, finding and kind (`observed`, `code`, `documented` or `hypothesis`). Cite the revision, date or run and describe limitations. No credentials or raw private payloads.
- Compare at least two relevant implementations before recommending a boundary. Cover all user-named products. For orchestration start with [Orca, Herder and T3 Code](../.agents/skills/solir-agent-runtime/references/peers.md). In `peers` link each distinct `product` to a `decision` and one primary `evidence` ID cited by that decision. Show its `mechanism` on the same operation, the `takeaway` that changes or confirms the choice and a `limit` on transfer. Document missing sources, non-comparability and remaining checks in `peerGap`, required with fewer than two peers. Use an empty list if none apply. The check verifies links. The lead checks relevance and source quality.
- Link each decision to its exact module name and evidence IDs. Compare a distinct alternative at the same boundary. A hypothesis alone cannot support a decision.
- Include a success case, a failure per decision and an unaffected control. Each scenario links a decision to a trigger, expected result and verification method. Reuse visible journey IDs where applicable. Include cancellation, restart and competing writers when relevant.
- For each metric give the unit, numeric target with its direction in `measure`, and the collection method. A baseline is `null` until measured or an object such as `{"value":2,"evidence":"two-turn-probe"}` linked to an observation. Put estimates and assumptions in the architecture budget.
- At seal and delivery include `outcome.results[id]` with `passed: true`, `observed` and `proof` for each scenario and `outcome.measurements[id]` with numeric `actual`, `comparison` and `proof` for each metric. Cite the relevant capture or redacted log section. Explain deviations in `outcome.impact`. Unresolved failures remain gaps. The script checks linkage and recorded results. The lead verifies the evidence, relevance and actual user-facing explanation.

### Worked example: live dictation into a draft

An illustrative design exercise, with no authorization to change dictation.

| | Current path | Proposed path |
| --- | --- | --- |
| Action | [Popover](../packages/ui-react/src/components/ComposerDictationPopover.tsx) subscribes to partial and final text, then Apply dispatches an intent | Show interim text at the insertion point. Capture the originating window, draft identity, revision and recording generation at start |
| Ownership | [Host](../apps/desktop/src-tauri/src/media.rs) owns recording. [Stave](../packages/stave/src/controllers/delightController.ts) applies a transcript to the composer | Keep recording in the host. Render a transient preview. Commit once through the draft owner only on an accepted final result for the same target |
| Failure | Stopping capture removes the listener before asking the host to stop | Distinguish finish from cancel. Check whether final delivery survives stop. Reconcile draft edits and discard late callbacks after cancellation or a target switch |
| Scope | Inspect the [native contract](../packages/native-spec/src/desktop.ts), event bridge, draft restoration and dictionary handling | Reuse the existing bridge where it can correlate results. No new agent requests, no durable write per partial, no change to send or the other thread |

Before splitting work, replay partial A, switch to B, then final A. B must retain its text. Repeat with duplicate finals on A and a denied microphone. Verify at most one accepted insertion, zero sends and working manual typing. If correlation is unreliable, keep explicit Apply and document the missing host guarantee. These are proposed acceptance checks.

## Product review and delivery

1. **Requirement.** State the real moment, obstacle, payoff, non-goals, current implementation and uncertainty. Walk the existing entry. Compare two relevant examples at the same moment and explain what to adopt or reject.
2. **Interaction.** Show entry, action, pending state, choice, effect and return in order in chat. Include cancellation, wrong click, denial, uncertain result, interruption and restart where applicable. Keep a scenario ID across design, implementation, traces and evidence. A single final screen is insufficient.
3. **Visual review.** Follow [product design](../.agents/skills/solir-product-design/SKILL.md). Label current captures and proposals, embed frames inline, keep explanations outside the UI and show actual-speed motion. Compare at use size against the anchor. Own the critique and show only viable options. Give a recommendation, the reason, the remaining cost and only the material decision still open.
4. **Architecture.** Reconcile the chosen interaction with the initial technical proposal before dispatch. Never relax a trust boundary for a faster experiment.
5. **State and proof.** Follow [interaction state](../.agents/skills/solir-interaction-state/SKILL.md) for competing or interruptible actions. Name guards, event order, stale messages, commit and recovery. Align visible outcomes across actors. Check dispatch safety, conditional progress and parity with the [formal map](../.agents/skills/verify-solir-formal/references/code-to-spec-map.md). Keep the shortest counterexample as a regression. Simple presentation changes need no new machine.
6. **Delivery.** Use [the swarm brief](../.agents/skills/solir-swarm-stage/SKILL.md) when delegated. The lead integrates once, drives [real acceptance](../.agents/skills/verify-solir/SKILL.md) and reports observations, version, affected paths, checks, elapsed time and gaps. Show actual frames inline. A passing model does not establish UX quality.

## Desktop isolation

Keep all desktop verification, screenshots, GIFs and retries off the user's active display. Run component tests headlessly first. For native evidence use [the virtual display harness](../scripts/solir-virtual-display.mjs) and the [live runbook](../.agents/skills/verify-solir/SKILL.md#virtual-desktop). A separate monitor still shares input and focus with the user.

1. Use [the Canvas harness](../scripts/solir-canvas-display.mjs) for browser checks. Batch scenes on one headless Chromium virtual screen with fresh isolated contexts. Never allocate a system display for a preflight, browser or retry. For native evidence require a fresh, explicitly leased virtual display in a private runner session. The runner retains a crash cleanup backstop. Use only a fresh background instance with temporary state and initial bounds on the leased display. Never launch on the user's screen and move the window afterward.
2. Bind a single owned PID and window ID. Verify the virtual display and window geometry before captures and actions. Use only window-scoped captures and background accessibility actions on fresh elements. No activation, foreground delivery, pointer events, global keys, clipboard automation, physical displays, or control of existing instances.
3. On unsupported input, refusal, stale identity, disappearing display or window drift, stop the live step and report the gap. Continue independent headless checks. Register cleanup as resources are acquired. On success, timeout, signal or failure, stop and await only owned processes, remove the generated scratch home, and verify the lease was released. Keep evidence and report cleanup failures. Never edit system color profiles. No fallback to the user's desktop.

## Preview the current page

The working product owns the UI. Start every feature preview, including a quick GIF or comparison, at the current application entry. Capture the unchanged page and change only the affected production components in a disposable checkout based on the same working sources, including relevant uncommitted changes. Use a private copy for exploration. Do not ship the experiment, overwrite user edits or create a parallel implementation. Prior HTML demos, screenshots and competitor recordings can inform a decision. Never edit or render them as the Solir page.

For Canvas follow [main.tsx](../apps/canvas/src/main.tsx) through [SolirWorkspace](../packages/ui-react/src/components/shell/SolirWorkspace.tsx) to the affected component. Use the existing Vite demo mode and dev host. For example, a footer experiment changes [SidebarNavigation](../packages/ui-react/src/components/sidebar/SidebarNavigation.tsx) in its real [SidebarContent](../packages/ui-react/src/components/sidebar/SidebarContent.tsx) layout. The input box, surrounding controls, shared styles, translations and routing stay live. Substitute only missing service data at an existing fixture boundary. Never reimplement navigation, inject UI in the recorder or patch a generated bundle.

1. Use the existing local product record. For a new choice initialize a design or style record with the actual source paths. Before any candidate edits run `pnpm product:check preview <task> base`. Open the emitted build, navigate to the real page and record the full viewport as `before.png`.
2. In an isolated copy with the same record and base, edit the scoped components and run `pnpm product:check preview <task> option-a`. Repeat from the original sources for other options. Each command builds the Canvas entry in memory and saves a private, uniquely named bundle and manifest under the record. Keep generated evidence out of Git. Return the evidence to the unchanged baseline checkout for review. Keep separate IDs for independent decisions.
3. In `plan.preview` set `owner` to the existing rendered component path, `variant` to the candidate name, `baseline` to the original PNG path, `viewport` to the size, scale and theme, `fixtures` to the data source and substitutions, and `control` to the unchanged neighbor and observation. Design and style require this evidence. For a settled exact change or fix requesting an advance preview, use the same fields and `surface: "canvas"` with `visual: true`. Ordinary fixes do not need a separate proposal.
4. Record the same route, state, viewport, locale and inputs. Inspect the whole page before cropping or placing captures side by side. For motion drive the real controls and record at actual speed. Show the baseline and proposal together and identify simulated data. Attach only reviewed artifacts. If the page cannot run, repair the launch path or report what could not be shown.
5. For a platform-owned native view use the real host. Record `surface` as `native`, `tauri` or `mobile`, its scoped source `owner`, original SHA-256 `sourceHash` and two distinct repository-relative binary paths `baseBuild` and `variantBuild`. Native shell behavior requires native evidence even if the content uses Canvas.

Review checks Canvas input fingerprints, included modules, scoped changes, build bytes and full frame dimensions. Review, dispatch and implementation start require the original source state. After implementation the delivery receipt binds the updated sources separately. The reviewer verifies the displayed route and the correspondence between the captures and the builds. A bundle digest alone cannot establish either. Recreate outdated reviews from the current page without carrying forward approval. Dispose of exploratory copies after preserving the evidence needed by the record.

## Product record

Use Node from the repository root. `pnpm product:check` calls the same script. One ID identifies one decision. Choose new IDs for independent alternatives. The following is a command example, not approval to implement.

```sh
node scripts/workflow.mjs plan -- packages/stave/src/controllers/sendReview.ts packages/ui-react/src/components
node scripts/product-review.mjs init handoff design -- packages/stave/src/controllers/sendReview.ts packages/ui-react/src/components
node scripts/product-review.mjs review handoff
node scripts/product-review.mjs dispatch handoff -- packages/stave/src/controllers/sendReview.ts
node scripts/product-review.mjs implement handoff -- packages/stave/src/controllers/sendReview.ts
```

Edit the generated `.solir-verify-evidence/products/handoff/record.json`. Use repository-relative files or directory roots for scopes. Narrow them to the actual task. Do not copy secrets, chat histories, private file contents or sensitive URLs into a record. Keep record images in its own directory. Reusing an ID never overwrites a prior record.

- Fill every applicable field. For exact work and fixes give the basis and declare whether the result is visual. For a design use distinct reference sources and real project tokens. List ordered PNG frames with screen, visible facts, action and image. Use optional `step` frames for intervening actions, one ID per journey and a cancellation destination. For timed interactions set `motion` to an object containing trigger, interrupt, reduced and preview (animated GIF).
- For a new style add `design.board` and `design.keyframe` PNG paths. Review the style separately. In the subsequent design reference its ID and digest as `design.style.preset` and `design.style.version`. Otherwise use the established project style and anchor.
- Every implementation record has `plan.architecture` with `model`, `owner`, `impact` and `verify`. System plans add `trace`, `commit`, `recovery`, `budget`, `ablation` and `modules` in dependency order. Replace suggested directory names with real responsibilities. Each module declares its contract, lifetime and exact write roots. Assign every root once, with no overlapping parent and child paths. Use `statechart: null` for simple flows. Otherwise fill states, events, stale, safety, progress and model with concrete transitions and references to applicable model boundaries.
- Review prints the technical plan, inline image links and the version of the plan and referenced bytes. For a new decision record the actual user's answer in `approval.message`, set `approval.by` to `user` and copy the reviewed digest to `approval.version`. Never infer approval from silence. Changes to reviewed inputs require a fresh decision. A style decision cannot authorize a journey.
- Before assignment the lead runs `dispatch` with the delegated paths. Each implementer, including the lead, runs `implement` with their exact paths and compares the printed version to the brief. Stop on a mismatch. In an isolated checkout transfer the approved record and necessary references privately and create a fresh baseline. The lead also inspects the actual worker diff.

## Bind delivery evidence

```sh
node scripts/product-review.mjs begin handoff
node scripts/product-review.mjs seal handoff
node scripts/product-review.mjs deliver handoff
```

1. Before driving the first action, set `run.inputs` to additional files such as shared styles and scenario scripts. Scoped Git files are included automatically. Set `run.surface`, `run.build` to the actual executable or built artifact file and `run.inputsUsed` to observed input modes such as mouse and keyboard. For visual delivery use tauri, native or mobile. A design preview cannot satisfy delivery.
2. Run `begin` and put its ID in `outcome.capture`. Place fresh captures in the printed private directory. Each ID needs `<id>-before.png`, `<id>-choice.png`, `<id>-after.png` and, for motion, `<id>.gif`. Exact visual changes use `primary`. Inspect actual pixels in the tested window and redact private data before sealing.
3. In `outcome.scenarios.<id>` set before, choice and after to observations such as `{"state":"Review open","input":"keyboard","metric":"Focus remains in the review field at 1280x800"}`. Include the recovery result. For nonvisual work save command output in `result.log` instead of screenshots. Record a finding, regression and gaps. A missing observation or unresolved gap prevents delivery.
4. Seal once, then verify with `deliver`. Re-capture if the source, build, environment declaration, frames or observation changes. New captures get their own directory. Never edit a receipt. Summaries must distinguish a failed attempt, simulated preview, actual desktop run and untested paths.

New captures sort scoped paths before computing the binding. Staging or committing unchanged files preserves the receipt. Older captures used the enumeration order of the original Git index. If an older receipt fails after staging, verify it against the original index first. You can preserve that verified path order as a JSON array in `source-order.json` beside the original `start.json`. The verifier requires every current path exactly once, reads the current files and checks the original binding. Keep both original files intact. If you cannot verify the original order, capture again.

A digest catches changed declared inputs. It cannot authenticate the author, establish the completeness of the dependency list, prove a running binary matches a path, judge aesthetics or intercept arbitrary edits. The lead verifies the actual user decision and inspects evidence. CI runs contract regressions without uploading private records.

## Verification by scope

```sh
node scripts/workflow.mjs plan -- packages/stave/src/controllers/sendReview.ts
node scripts/workflow.mjs start handoff -- packages/stave/src/controllers/sendReview.ts
node scripts/workflow.mjs changed --since handoff
node scripts/workflow.mjs feature --since handoff
node scripts/workflow.mjs models --since handoff
```

`pnpm workflow` uses the same phases. In a dirty or shared checkout take the baseline before editing. Include moves, deletions and generated outputs. A narrower `-- <paths>` may follow `--since <task>`. With no baseline use Git HEAD or `--base <full-commit>` plus untracked files. Explicit paths in plan and models describe proposed scope. Changed and feature filter actual changes. Plan is read-only and never runs its suggestions.

Use `pnpm quality:policy` to check deadline ownership, timer outcomes, branch shape and named limits. For a split, run `pnpm quality:architecture` against the existing inventory and inspect the full and matched dependency graphs before updating it. Keep the previous report for comparison. The [architecture checks](../CONTRIBUTING.md#review-architecture-changes) also run through the integration gate.

| Trigger | Lead action |
| --- | --- |
| Edit | Uncached changed check, including syntax, formats and conflict markers. Workers stop here. |
| Branch push or PR update | Solir Quick CI targets a result within one minute. It runs changed-file checks, source policy and workflow regression tests in parallel. |
| Feature | Scoped Go packages, related Vitest cases or workflow tests. A 15 s test budget stops automatic expansion. Run a focused type check for public API changes. Report unmatched paths and incomplete checks. |
| Experience | Exercise relevant real inputs, split widths, themes, DPI, scroll and focus, long data, interruption and return. Observe the actual runtime when claiming a runtime result. |
| Models | Run affected TLC and Lean targets. Paths are a lower bound. Include indirect guard changes. Report properties and gaps. |
| Integration | `make check-gate` once per combined candidate. CI and the local runner select models from [shared rules](../scripts/model-scope.json). The runner uses its own rules over candidate changes and the local overlay. Coordinator retains its required two-stage verification and snapshot checks. |
| Release | `make check-deep` adds all models, NilAway, hygiene, packaging and CLI checks. Use the live probe for host and trust claims. |
| Nightly | Scheduled `make check-nightly` adds full Race and timed Fuzz. Manual diagnosis of a specific concurrency regression may use a targeted race test. |

Before merging, check the Solir Integration result for the exact candidate. Approval, enabling auto-merge and entering the merge queue each request integration. If no event covered the current revision, run Solir Integration manually for that branch. Manual integration includes all models. The release workflow requires `make check-deep` before starting either macOS build.

A sync with unchanged verified content does not justify repeating a product cycle. Inspect actual diff and source identity. No gate grants permission to execute untrusted code, read credentials, approve a candidate or push. Fail closed when a required check cannot run. Keep deterministic violations in types or guards, declared exceptions in a shrinking inventory and UX judgments in human or agent review.
