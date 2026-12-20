---
name: solir-interaction-state
description: Model interrupted, asynchronous or competing Solir operations across windows, agents, threads, approvals, runtime handoff, artifacts and verified delivery. Skip static presentation changes.
---

# Interaction state

Use [one journey record](../../../docs/workflow.md) and [the current ownership table](../../../docs/architecture.md). Use a simple value for an independent flag, a discriminated union for exclusive modes and a statechart for competing transitions. Avoid a second runtime store.

1. Identify what survives reopening. For each fact name the sole writer, lifetime, identity, version and invalidation event. Distinguish persistent facts, pending intents, local drafts, connection state and motion. A window owns a view. A process owns execution. A provider thread is scoped to its adapter.
2. Draw transitions in the conversation. Record source, event, guard, next state, commit, effect and recovery. Opening an action, confirming it and observing its receipt are separate. Reconnect by reconciling authoritative facts before retrying. Reject stale responses before applying effects. A hidden panel cannot cancel a run.
3. Identify the invariant, progress obligation and explicit fairness assumptions. Include both orders of concurrent actions, replacement, revocation, timeout, lost reply, restart and duplicate delivery. Use [formal verification](../verify-solir-formal/SKILL.md) for interleavings. A visual state table never substitutes for a proof.
4. Replay the same scenario ID from each relevant view. Compare the selected Thread, background writer, Coordinator and workbench. Only visible differences need separate acceptance frames. Check focus, draft, scroll position and permission scope on return.
5. For migrations map old facts to new owners and specify safe recovery for missing fields. Compare pure projections on identical traces. Never double-send actions, duplicate paid runs or disable security in production. Retire the previous writer after parity, preserving a rollback path.

## Example to test when changing verified delivery

| ID | Interleaving | Coordinator and review | Authoritative result |
| --- | --- | --- | --- |
| late-change | A newer candidate replaces the reviewed commit while a Diff is open | Keep reading position, identify stale review and disable old confirmation | Reject the stale request, verify the replacement |
| late-reply | Git commits before the response is lost | Show reconciliation, restore the actual result on return | Check the target before retrying, never merge twice |
| runner-down | Required checks cannot start | Preserve the delivery, identify the environment issue | No merge offer and no invented worker fault |

These are acceptance targets. Record actual behavior and uncovered cases separately.
