# Project coordination

A local project can use its main conversation to investigate a problem, review a
small set of assignments and check a proposed change. The main session owns the
assignment. A thread owns its run and its working tree. A successful check
belongs to one exact candidate. A new run, a new patch or a new target can
invalidate the option to merge.

## Working through a problem

1. Create a project with a name to get a private empty folder on this Mac.
   An optional goal becomes the first saved project instruction. Creating a
   project does not run the goal. For code changes, choose a local repository
   instead and review the resolved root before granting access. Reopening
   an existing folder preserves its instructions. The empty folder has no
   Git history for worktree edits.
   Describe the problem in the main conversation. The coordinator is prompted
   to answer short questions directly, reuse a compatible idle thread for a
   follow-up and link to ongoing work. Routing depends on the runtime.
   **Automatic** is the default. Review the verification command when shown.
   Sending the message lets Solir divide the work, check changes and attempt
   repairs within existing permissions and limits.
   To review work first, choose **Manual** next to the message. Check the
   suggested scope, model and file access, then start the selected tasks.
   Unselected suggestions stay idle. A queued follow-up keeps its chosen model.
2. Use **Overview** to find ongoing work and items needing attention.
   **Context** contains files, sources, outputs and the environment.
   Inspect results in the thread or the main conversation. Read-only research
   can finish without files. In both automatic dispatch and an approved
   selection, review keeps the research as untrusted observations. Only
   editors can supply patches. A failed or unexpectedly modified research
   result blocks integration. An edit that produced no files needs attention.
   An unreadable diff is unknown and cannot trigger an empty-edit retry.
   Bringing a reply to main chat stages it in the existing draft. After a
   read-only follow-up the original assignment is historical. Only the
   current reply can be staged. A late reply waits for its own text block.
3. Review the proposed changes and the verification command. The existing
   script trust and execution permissions still apply. Automatic edits share
   one allowance across empty deliveries and failed checks for that verification.
   For example, one retry after an empty edit and one repair after a failing
   check consume the default two. The original approved assignment is separate.
4. Check the result and confirm the exact tested commit locally. If the proof
   is missing or stale, inspect the change and verify again. The application
   rechecks availability on refresh, focus and reconnection and checks again
   at confirmation. An open window does not continuously watch every file.
   Local checks and the remote pull request have separate results.
5. Stop cancels pending starts from that run. Work still stopping occupies its
   slot. After an interruption, open **Settings > Projects** for any inspection
   items. Inspect the original execution and worktree. Confirm it stopped only
   when that is known. Resolving the inspection records the decision. It
   neither restarts work nor supplies missing verification evidence.

## Controls

Open **Project settings** to edit project instructions and the default model.
Save instructions explicitly. Each save checks the revision, including the
first save. If another window has changed the instructions, keep a copy of
your draft and reload the saved version before applying your edits. Long
instructions have a bounded excerpt in the coordinator prompt. They never
grant access or authorize a merge.

Expand **Advanced settings** for **Automatic**, **Manual**, global defaults,
**Use global default** and the five limits. The header identifies the
affected project, or the global default when no local project is selected.
Choosing a mode saves it immediately. The same choice in the main composer
updates that project. Changing a setting never sends a prompt, starts a task
or stops work that was already accepted. Use Stop for that. Any work that
needs inspection stays visible with advanced settings closed. Each limit inherits
independently. Reset a field to inherit it again and choose **Save limits**.
Save or discard a draft before switching scope, changing mode or collapsing
the controls. On a conflict, review the draft and reload before trying again.

On entry, the local client waits for the current project policy. A failed read
leaves Manual available with a retry. Existing Manual drafts stay Manual on
passive refresh, even when the global default changes. Choose Automatic to
apply it to that draft. Chat only and Read only remain explicit conversation
choices. Goal continues to use its own confirmation and execution path.

| Control | Initial value | Allowed | Enforcement |
| --- | ---: | ---: | --- |
| Suggestions per request | 4 | 1–32 | Candidate list for one request |
| Tasks per confirmation | 2 | 1–32 | Starts from one approved selection |
| Concurrent threads | 6 | 1–32 | Occupied project slots and direct batch size |
| Consecutive coordination rounds | 5 | 1–50 | Automatic continuations from a main session |
| Automatic edits per verification | 2 | 0–10 | Shared retries and repairs, zero disables both |

The upper bounds limit input. Workload performance depends on available resources. A
selection must also fit the available slots. Lowering concurrency below current
occupancy leaves running work alone and blocks new occupancy until it fits.
Raising a setting cannot enlarge an earlier approval. Fast completions free
capacity without replenishing the start count of an open batch. A new explicit
user instruction can start a fresh coordination budget. Usage in the settings
response describes the current scope and pending work.

In [workspace.proto](../proto/solir/clef/v1/workspace.proto),
`CoordinationSettingsRequest` uses an empty project ID for global defaults.
Omit all change fields to read. A write includes the returned
`expected_revision` and exactly one of these operations.

| Operation | Request | Result |
| --- | --- | --- |
| Select a mode | `manual = true` or explicit `false` | Save Manual or Automatic and preserve all limits |
| Reset a mode | `inherit_mode = true` | Remove that mode override and preserve all limits |
| Save limits | `overrides` | Replace only numeric overrides. An empty message resets them. Zero repairs survives serialization. |

The response reports `manual` when set and `inherited_manual` for the parent.
A missing override follows its parent. The global parent is Automatic.
Older policies with only limits keep all their values. An older daemon with
no `inherited_manual` cannot acknowledge a mode, so the new client keeps
automatic dispatch unavailable. Automatic sends from the main composer
include the reviewed policy revision. The gateway refuses new automatic
requests under Manual, including submissions from an older client.

The revision includes the parent policy. A stale write fails with
`COORDINATION_REVISION_CHANGED`. Settings and `CoordinationResolveRequest`
require local IPC. A project scope must be an active local project.
`confirmed_stopped` is required when the inspection holds uncertain executions.

## Ownership and recovery

### 1. Evidence from execution to confirmation

The [coordinator](../internal/clef/coordinator_dispatch.go) reads the child
run receipt and the worktree manifest. The [delivery projection](../packages/stave/src/types/threadDelivery.ts)
uses the same evidence for the card, sidebar and overview. A normal process
exit alone cannot complete an edit. Missing scripts, unreadable files, a
replaced run and a failed quality check cannot supply a verified candidate.

Verification binds the source thread and completed run, source revision and
patch, target baseline, tested commit, verification command digest and required
checks. Manual branch verification has its own origin. A new verification
or dispatch retires an old candidate. Discussion and an idempotent replay of
the same request do not create a fresh approval.
`ProjectConfigGetRequest.verification_run_id` requests a passive check against
current state. The client clears eligibility while refreshing and discards
late replies. [Merge](../internal/clef/verified_merge.go) requires both
`MergeSessionRequest.verification_run_id` and `verified_commit` and validates
the live sources and target again. Older clients missing these fields cannot
confirm a verified merge. Old history is never upgraded into a new proof.

### 2. Admission and policy

The [ledger](../internal/clef/orchestration/ledger.go) belongs to Clef.
Its [admission rules](../internal/clef/orchestration/admission.go) account for
active slots, held executions and repairs. The gateway reserves the selected
batch as one change and serializes the final launch check with policy changes,
revocation and stop. The check includes the original parent run even when a
later turn has become current. Goal, manual follow-up and coordination share
session admission. Approval decisions have one winning answer for the same
question and revision. Legacy approvals retain conservative bounds.

Each [repair](../internal/clef/orchestration/repair.go) must own the preceding
completed result. Reserving an edit consumes an allowance before execution.
The new run replaces that source only when its own receipt matches. An
ambiguous start is held for inspection. A read or a failed check alone does
not create permission to edit.

### 3. Durable completion, observation and reporting

The gateway stages activity changes with a cloned ledger and saves the
combined snapshot before publishing. A failed save leaves the previous
committed state available. The last completion transfers responsibility to
the [pending queue](../internal/clef/orchestration/wake.go) or returns to the
synchronous caller. A claim keeps the pending record. Settlement requires
a matching receipt and no unresolved execution. The session log and project
snapshot are separate durable records. Recovery correlates their identities.

| Interruption | Recovery |
| --- | --- |
| Selection reserved before acceptance | Restore only a provably unsent batch with unchanged authority, source and targets |
| Child may have started, terminal receipt missing | Hold the slot and target, surface inspection, avoid automatic resubmission |
| Completed edit recovered without current proof | Keep the result available for inspection and explicit verification |
| Main report appended before settlement | Reuse the immutable notice receipt and finish settlement |
| Coordination budget exhausted | Report the pause and leave the next instruction to the user |

[PR observation](../internal/plugins/github/pr_watch.go) shares one authorized
read per matching scope in a sweep. Each subscriber advances its own cursor
after delivery. On an uncertain receipt it retries the same notice identity
before advancing. Detach and revocation invalidate late work. The first read
and a read after restart also reconcile waiting subscribers. Passive polling
does not run a model. Scheduled merge synchronization requires explicit
permission in both the defaults and the subscription. A manual sync remains
a separate action with local branch and worktree checks.

The [check rollup](../internal/plugins/github/pr_checks.go) requires complete,
nonempty evidence for the current head, unique check identities and current
attempts. Missing, ambiguous, truncated or stale evidence cannot establish
success. The current GraphQL query reads up to 50 contexts. Additional pages
and the REST fallback leave the result unproven. Observing check results does
not establish every possible repository branch protection rule.

## Invariant index

The table links each rule to a regression test. Model names refer to
[formal/clef](../formal/clef). [Projects.lean](../formal/clef/Projects.lean)
also proves preservation, capacity and charging bounds, the separation of
observations and patches, origin and confirmation checks, and why an
ambiguous receipt cannot justify blind replay. Its execution policy theorems
cover inheritance, stale changes, automatic admission and Manual draft
preservation. The two-window [ProjectMode model](../formal/clef/ProjectMode.tla)
abstracts the parent and project versions into a single revision and uses
one numeric field to check independence from mode changes.

| ID | Enforced property and owner | Regression | TLC model |
| --- | --- | --- | --- |
| I01 | Completion keeps a responsible caller or durable successor in the ledger | `TestCoordinationCompletionAndWakeHaveOneCommit` | ProjectWake |
| I02 | Recovery reoffers only proven unsent work | `TestCoordinationRestoreOnlyUnacceptedSuggestions` | ProjectRecovery |
| I03 | Dispatch checks the current grant and original authorization | `TestCoordinationRevocationBeforeDispatch` | ProjectFlow, ProjectSlots |
| I04 | Admission reserves capacity and maintains the original start bound | `TestCoordinationUnknownOutcomeKeepsOriginalStartLimit`, `TestCoordinationReducedCapacityAndStaleCompletion` | ProjectSlots, ProjectBatch |
| I05 | Stop retains the slot and write target until exit or reconciliation | `TestCoordinationContendedSlotRemainsOccupiedUntilExit` | ProjectFlow, ProjectRecovery |
| I06 | Recovery distinguishes execution, inspection and report receipts | `TestCoordinationRecoverySeparatesReportAndExecutionReceipts` | ProjectWake, ProjectRecovery |
| I07 | Verification charges every automatic edit against the same grant | `TestVerificationEmptyAndOrdinaryRepairShareOneAllowance`, `TestVerificationNoFreeEmptyRetry` | ProjectFlow |
| I08 | Delivery and confirmation bind the current source, proof and candidate | `TestOnlyLocalCoordinatorCanMergeTestedCommitOnce`, `TestCoordinationDirectMixedDelivery` | ProjectRouting, ProjectConfirmation, ProjectEvidence, ProjectReply |
| I09 | Remote success needs complete checks on the current head | `TestCheckRollupBindsRequiredAttemptsToCurrentCommit` | ProjectEvidence |
| I10 | The watcher keeps per-subscriber progress on a shared read | `TestWatchSubscribersAdvanceIndependently` | ProjectEvidence |
| I11 | A decision has one current answer | `TestDecisionGateRacingAnswers` | ProjectSession |
| I12 | Session notices bind a stable key to one result and payload | `TestNoticeReceiptBindsContentAndKind`, `TestCoordinationNoticeDedupeAcrossRestarts` | ProjectReports |
| I13 | A session has one continuation owner and honors the original stop | `TestCoordinationGoalAndDispatchHaveOneOwner`, `TestCoordinationQueuedWorkRespectsOriginalStopAfterNewTurn` | ProjectSession, ProjectFlow |
| I14 | Approvals remain visible and deferred results retain a destination | `TestCoordinationWaveChildApprovalBubbling`, `TestCoordinationWaveBudgetGuardAndExplicitPrompt` | ProjectReports |
| I15 | Versioned mode changes preserve limits, survive restart and guard new dispatches | `TestCoordinationModeAdmission`, `TestCoordinationModeInheritanceAndRestart`, `TestCoordinationModeWriteConflicts` | ProjectMode |
| I16 | A passive policy refresh cannot turn a Manual draft into an automatic submission | [Main composer tests](../packages/stave/src/state/projectExecution.test.ts) | ProjectMode |

## Verification and operations

Run the combined scenario with a temporary Git repository, scripted worker
responses and a real verification command.

```sh
go test -count=1 ./internal/clef -run '^TestCoordination(TwoTasksRepairRestartAndConfirm|DirectMixedDelivery)$'
go test ./internal/clef/... ./internal/sessionlog ./internal/projects ./internal/plugins/github ./internal/bridgeindex
make check-formal
make model-coordination-faults
```

The first scenario starts read-only and editing work together, retries an empty
edit, repairs a failed check, restarts and replays the request, then confirms
the tested commit once. The second checks the same two roles on the direct
dispatch path. On macOS, run the [desktop suite](../tests/README.md) with
`SOLIR_CUA_ONLY=projectOnboarding,superAgent,projectSuggestions,projectDelivery make test-cua` to exercise
the automatic default, switch to Manual, inspect the inherited limits,
follow up on a read-only task and compare research with an empty edit.
The [fault runner](../formal/clef/project_checks.py)
checks named counterexamples and reachable success paths. TLC explores finite
instances. Lean proves statements about the specified transitions. Neither
establishes an external provider's delivery guarantees or a wall-clock deadline.
Progress requires a functioning store and eventual service of pending work.

If delivery duplicates, an unrecognized execution or an incorrect candidate
appears, choose Manual to suspend new automatic requests, preserve the ledger
and session logs, and inspect the affected project. Disable automatic edits by setting the
allowance to zero. This does not stop active runs. Reconcile before starting
replacement work. Keep compatible clients and daemon together when rolling
back. Do not remove pending records to clear a warning. Check ordinary chat,
Side Chat, read-only work and a second project as unaffected controls.
