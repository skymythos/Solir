# Project coordination

A local project can use its main conversation to investigate a problem, review a
small set of assignments and check a proposed change. The main session owns the
assignment. A thread owns its run and its working tree. A successful check
belongs to one exact candidate. A new run, a new patch or a new target can
invalidate the option to merge.

## Working through a problem

1. Create a project with a name to get a private empty folder on this Mac.
   An optional goal stays separate from instructions and notes. Creating a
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
2. Open the project to return to the main conversation and **Overview**.
   Each dispatch records the originating coordinator turn on the worker.
   Following either a previous message or the current Overview row opens
   that worker beside the main conversation. The two drafts stay separate.
   On older records an explicit thread link can supply the missing origin.
   Finished work is idle unless a review, merge or resolution applies.
   Mark a thread resolved, reopen it from the thread or continue with a new
   assignment. An active run, a failed operation or a pending approval
   takes precedence over a previous resolution.
   The project title opens the main conversation. The adjacent disclosure
   only changes the visibility of its rows. Standalone conversations and
   isolated workspaces appear once, at the same level as the tasks. A
   linked chat shows the isolated branch beside its name. The workspace
   picker still opens an existing branch without creating another one.
   The running count includes work behind a closed panel and excludes
   threads waiting for a decision. You can steer or stop the selected thread
   without changing the main conversation.
   Under **Waiting on you**, approve or reject a command directly in
   **Overview** or in the requesting thread. The host presents the same
   request in one place at a time. A coordinator message cannot authorize
   a worker. Runtime adapters enforce the selected policy for each new run.
   **Project settings** edits instructions and memory under one revision.
   Earlier files retain their text as instructions. Saved notes use a
   reserved section. Reload after a conflicting edit to see the newer revision.
   Add files or folders at creation or later from **Context**. Review any
   same-name replacements, then click a project copy to preview it. Removing a
   copy leaves the original file in place. **Context** also shows repository
   sources, thread outputs and the environment. From the plus after the tabs,
   open **Scheduled tasks** to inspect existing schedules and run history.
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
**Coordinator** uses the model picker for the main conversation. Its
selection applies to the next message. **New threads** saves a model and
effort for the selected runtime under the project's current settings
revision. For an automatic assignment without an explicit model, the
matching new thread uses the saved preference. A manual suggestion can
override it on that task. A different runtime, a resumed thread and an
already accepted assignment keep their own selection. Choose **Use
suggested models** to remove the default. A pending limit edit must be
saved or discarded first. A conflicting write leaves the stored value in
place until you reload and choose again.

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

### 4. Following a worker across turns

In the `primary` scenario, Docs finishes a first assignment and receives a
second while API waits for a command decision. The previous conversation
link and the current row both open Docs. Closing the panel leaves one
running worker. A decision for Docs on its first run cannot settle a new
request on its second run.

The [coordinator](../internal/clef/coordinator_dispatch.go) identifies
the worker by project, parent session and child session. The worker keeps
its originating turns in `requestRunIds`. Each assignment has a fresh child
run ID. [Stave](../packages/stave/src/state/projectThreads.ts) projects
the current assignment from child sessions and activity reports. A
[resolution](../packages/stave/src/di/projectResolution.ts) belongs to one
child run. The local host sends `PROJECT_RESOLVE_THREAD` with the observed
version. The [daemon](../internal/clef/orchestration/project_resolution.go)
checks the project, parent, child, latest run and inactivity. It publishes
the next version only after a successful save. Each window ignores older
versions. A new assignment invalidates the previous mark. Reopening records
when the user acted and starts a new inactivity interval. Earlier local
markers only apply to children without a server record.

[Project memory](../packages/stave/src/controllers/projectMemoryHelpers.ts)
uses a project ID and expected revision. Each turn reads shared project
context and [its own session history](../internal/clef/turn_prompt.go).
[Outputs](../packages/stave/src/types/projectKnowledge.ts) retain their
producer thread ID. A link back to an output's producer requires a current
child of the same project.

The [Overview card](../packages/ui-react/src/components/conversation/OverviewDecision.tsx)
requires a pending record. A waiting status alone cannot produce a decision.
The [host](../apps/canvas/src/bootstrap/tauriApproval.ts) checks the pending
challenge and command before requesting authorization. The
[gateway](../internal/clef/gateway_approval.go) verifies the response and
rechecks the run before committing. A missing or expired host request cannot
grant permission. The [runtime bridge](../internal/clef/structured_approval.go)
checks live permission again before returning an allow decision. An eligible
Full Access command takes the direct path. The same example in Auto requires
the host decision. These per-run permissions are separate from Automatic
and Manual assignment selection.

## Reference behavior and boundaries

The reference for the local journey is
[working in a Claude Code Project](https://code.claude.com/docs/en/claude-projects#work-in-a-project).
The table describes observable Solir behavior. The approval surface is a
Solir extension. The executable models below specify Solir transitions.

| User action | Observable result | Authority |
| --- | --- | --- |
| Open a project, close Overview, expand the project | Main chat stays in the center. The count tracks running children once each. Waiting work has a separate indicator. | Latest child session and live activity |
| Follow an earlier link or select the current row | Both reach the same worker. Its composer and history stay separate from the main draft. Back restores the thread list. | Active view and membership in this project |
| Ask for suggestions, then choose a subset | Manual keeps the draft in suggestion mode across passive refreshes. Clearing a temporary choice restores the workspace default. | Versioned coordination settings and the current draft |
| Run several tasks, then steer one | Each worker retains its history. Stop and approval act on the selected run. The coordinator receives reports. | Coordinator and child run IDs |
| Open Threads | Ready for review requires a current open PR awaiting review. Landing requires a merge queue or an approved PR with auto-merge. A local diff alone does not imply either state. | Authorized GitHub observation for the run and bound URL |
| Complete or reopen work | A manual mark, all current PRs merged or seven inactive days can resolve finished work. Reopen overrides a previous merge. | Durable child mark, current PR observations and last activity |
| Add inputs or review an output | Input copies belong to the project. Outputs link to their producer. A pending picker or read cannot navigate. | Project, view, source revision and child link |
| Inspect a scheduled task | Existing recurring and one-time tasks are scoped to this project. Opening history requests no run. | Existing automation catalog and read operations |
| Decide a gated command in Overview | Opening its thread moves the same trusted decision. Only a matching signed result can settle it. | Native host and Agent Runtime Adapter |

### Replies and notifications

A worker question moves its row to **Waiting on you** and leaves the
running count. Open the worker to answer. The question and any pending
command on a different worker stay separate. The
[input hub](../packages/stave/src/di/userInputHub.ts) accepts the answer
only from the current view, session, run and request. Completion and
disconnect release obsolete callbacks. Submitting an answer has no access
to the permission ledger.

The desktop project menu has three notification settings. The primary
window sends a notification for an unseen coordinator completion, question,
permission request or error. A user can include ordinary worker completions
or mute the project. The preference is stored locally for that project.
The notification contains the project name and a generic localized event,
without prompt, answer, command or output text. The application suppresses
foreground, repeated and replayed events. Operating system delivery is
outside the model.

### Input copies and memory

The [creation receipt](../packages/stave/src/types/projectCreation.ts) binds
the form revision to the selected project. Leaving the view or replacing the
draft revokes the handoff, including when a user comes back before a reply.
The local browser file handles stay in memory. A failed creation or a late
reply cannot start an import. The [Context client](../packages/stave/src/di/projectInputs.ts)
sends at most 2 MiB per chunk. The local-only `PROJECT_INPUTS` operation
stages the batch in [project storage](../internal/projects/knowledge/inputs.go)
outside the repository. Only publication of the complete index makes new
copies visible. An interrupted upload can be cancelled before publication.
After submission, reload the list to reconcile a lost receipt. A concurrent
replacement with an older revision fails. Hidden entries and `node_modules`
are skipped. The local bounds per selection are 1,000 files, ten folders,
480 MiB per file and 2 GiB total.

An agent can list or read a versioned copy through the project artifact tools
with `scope=inputs`. It cannot authorize an import, replacement or deletion.
A new turn reads the shared goal, instructions and recent notes. An existing
turn keeps its prompt. Repository files, uploaded copies, authored outputs
and private worker histories have independent owners.

### Integration boundary

Solir uses configured local runtimes, local folders, isolated Git workspaces
and the existing GitHub connection. Rendering a row cannot open, approve,
merge or push a pull request. The PR watch reads the current binding and
rechecks authorization before applying a result. Unknown observations stay
unknown. The executable checks use controlled providers and repository
fixtures. They do not establish proprietary routing, managed cloud
provisioning, hosted account limits or organization-wide access behavior.

The new session fields are `thread_pull_requests` and `thread_resolution`.
Update the desktop client and daemon together. An older daemon lacks the two
new operations. Preserve the project directory, copies and session records
during rollback. A missing operation must surface an error without a local
success mark.

## Decision models for project work

Open **Settings > Models & Engines > Decision model > Configure** on the local
desktop. All four scenarios start off. Select one local project to limit the
trial to its automatic turns. A missing project rule inherits the global
default. An explicit **Off** blocks inheritance for that scenario.

1. Choose **Add provider**, select TypeSafe and save a separate API key.
   This registers the service without model discovery or an inference call.
   The desktop Keychain owns the key. A CLI login does not supply it.
2. Choose **Use Jev in shadow**. Inspect the two proposed rules for thread
   routing and PR review. This shortcut leaves both advisory scenarios
   unchanged. **Cancel** discards the draft. **Save policy** writes all rules
   for the selected scope together. Shadow and Active can incur provider fees.
3. Continue a finished thread from the main project conversation. Ask to
   repeat its checks, then ask for unrelated work. Use **Refresh** to see
   observations, abstentions, failures, the last result and its latency.
   For routing, the denominator includes only completed coordinator choices
   with a usable model prediction. A new thread, multiple assignments or a
   direct answer count as normal planning. A match is agreement, not a measure
   of task correctness.
4. Select a provider and model for each scenario independently. Switch to
   **Active** only where the comparison supports it. Save **Off** to stop
   future requests. Use **Global** on a project rule to resume inheritance.

| Scenario | Information given to the service | Effect of a current Active result |
| --- | --- | --- |
| Routing and follow-up threads | Short prompt and up to eight titles under opaque IDs | Continue exactly one eligible finished child through normal dispatch when both intent and target agree. Otherwise let the coordinator decide. |
| PR review and repair triage | One eligible review excerpt with its relative file path | Consider one local edit under the separate grant below. A verified failed CI check needs no inference. |
| Rank context sources | Short prompt and up to eight source basenames | Offer one name for the coordinator to check. No file bodies are sent by this step. |
| Model selection | Short prompt | Advise on complexity for a new assignment. A pinned model and existing thread selection take precedence. |

The [provider implementation](../internal/maas/decision/) uses the native
[TypeSafe endpoint](https://api.typesafe.ai/openapi.json) for `jev-latest`
or a pinned `jev-X.Y.Z`, the [Google Decisions API](https://aistudio.google.com/docs/decisions-api)
for `gemini-decision-2` or `gemini-decision-1` and the
[OpenAI Decisions API](https://developers.openai.com/api/reference/resources/decisions/methods/create)
for `gpt-6-luna`. Only the official HTTPS origins are eligible. Redirects,
custom gateways and CLI credentials are excluded. A configured Google or
OpenAI API provider at the same official origin can also be selected
explicitly. A dedicated decision service cannot be selected as a chat model,
a CLI provider or a source of tool credentials. Adding Google does not add
a Gemini CLI runtime.

### What shadow records

A local automatic project turn with a short plain prompt can request a
decision. Direct worker messages, explicit assignments, handoffs, attachments,
manual dispatch and standalone chats keep their existing path. Thread routing
also requires one to eight eligible children in the same project and parent.
If a worker is busy or ineligible, normal planning continues. Shadow runs
asynchronously and cannot dispatch a child, add a prompt hint or authorize
a repair. Only matching active decisions can change execution.

The service sees bounded excerpts after secret, URL, email and common path
redaction. Fenced code and private key blocks are excluded. A prompt or review
can still contain sensitive business information. Choose **Off** for content
that must remain local. The gateway keeps up to 96 aggregate rows in memory,
without the question text, provider response or key. Restart clears the
counts and one-time grants. Policies and the repair ledger survive restart.

The [runtime checks](../internal/clef/models/decisions.go) cap concurrent
requests at four. Each Active request has 1.5 seconds and each Shadow request
has 8 seconds. There are no automatic HTTP retries. The following minimums
apply to every required choice. Solir uses these local admission rules
to decide whether to act. Malformed, partial and stale answers have no authority.

| Scenario | Top probability | Lead over every alternative | Confidence |
| --- | ---: | ---: | ---: |
| Thread target and continuation | 0.95 | 0.80 | 0.90 |
| Review repair | 0.98 | 0.85 | 0.95 |
| Context or complexity | 0.85 | 0.50 | 0.80 |

The [policy RPC](../internal/clef/decision_settings.go) requires local IPC
and the current global revision. On a conflict, cancel the draft, refresh
and reapply the change. A missing key pauses the saved rules. **Add key**
restores that provider in place. Removing a service disables every rule that
uses it. Recreating it cannot restore those rules. An earlier credential
generation cannot authorize work after removal or rotation.

### One local repair of a watched pull request

1. Bind the open pull request to a finished editing thread in an isolated
   workspace. Use the GitHub connection with `pr_watch_mode=auto_fix` and a
   matching `auto_fix` subscription. A passive watch or a manual refresh
   never starts a decision repair. Only a scheduled sweep supplies evidence.
2. Confirm that the isolated directory is clean, its `origin` identifies
   the watched repository and `HEAD` equals the full PR commit. A private
   snapshot with no matching remote or commit cannot be used as-is. Solir
   never resets or checks out a branch to force a match.
3. Select the project, choose **Active** for review, select the exact PR
   and commit under **Allow one local repair** and save. This local grant
   requires an idle automatic workspace with a positive repair budget.
   The host must stay connected. No selection on save revokes that project's
   grant. Saving global defaults clears outstanding grants.
4. The [watch](../internal/plugins/github/pr_repair.go) checks the authenticated
   repository, head, watch and subscription. Drafts, forks, merged PRs, merge
   queue entries and auto-merge requests are ineligible. A confirmed failure
   on the current head takes priority. Otherwise the latest eligible published
   human comment on a current unresolved review thread is classified.
   Discussion or an uncertain answer cannot start work.
5. Solir rechecks the event and checkout before reserving the head and
   again before launching the worker. The [durable receipt](../internal/bridgeindex/repair.go)
   is keyed by project, PR and commit across workers. A failure before
   reservation can be retried on the next sweep. An interrupted or uncertain
   launch after reservation consumes the attempt, including across restart.
6. Follow the result in the existing editing thread. It inherits the
   current Auto or Full Access policy through the Agent Runtime Adapter.
   Only verified workspace file operations are admitted for this run.
   Command, network and further delegation requests are rejected. Inspect
   the uncommitted diff and run verification separately. The decision path
   issues no GitHub write, push, merge, commit or approval. A queued action
   alone does not establish that the repair passed.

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
| I17 | One current child row and the same running count across views, independent of older origin links | [Project journey](../packages/stave/src/state/projectJourney.test.ts), [sidebar and panel](../packages/ui-react/src/__tests__/projectJourney.test.tsx), `TestProjectContinuityAcrossRestart` | ProjectJourney |
| I18 | Navigation, steering and interruption respect the selected worker, main draft and current resolution | [Thread actions](../packages/stave/src/di/projectThreadActions.test.ts), [resolution](../packages/stave/src/controllers/resolveThread.test.ts), `TestFollowUpAdmission`, `TestSteerFallback` | ProjectJourney, ProjectSession |
| I19 | Only the matching host decision can authorize a gated command. An eligible Full Access command has no extra prompt | [Overview decisions](../packages/ui-react/src/__tests__/overviewApproval.test.tsx), [host challenges](../apps/canvas/src/bootstrap/tauriApproval.test.ts), `TestRuntimeCommandPermissionRoundTrip` | ProjectJourney, ProjectPermission |
| I20 | A new turn reads the saved project revision and its own history. Output links retain producer identity | [Project memory](../packages/stave/src/projectMemory.test.ts), [output navigation](../packages/ui-react/src/__tests__/projectKnowledge.test.tsx), `TestProjectMemoryRevisionAndConcurrentAppend`, `TestProjectContinuityAcrossRestart` | ProjectJourney |
| I21 | Review and Landing require current authorized PR evidence. A week of inactivity may only resolve finished work | [Row grouping](../packages/ui-react/src/__tests__/projectThreadGroups.test.ts), [watch](../internal/plugins/github/pr_overview_test.go), `TestProjectPRFollowsTheCapturedRunAcrossSessionSnapshots` | ProjectOverview |
| I22 | Copied inputs are revision-bound and atomically published. Workers only read | [Copy tests](../internal/projects/knowledge/inputs_test.go), `TestProjectKnowledgeRPCsAndChildThreadRoleIsolation`, [Context UI](../packages/ui-react/src/__tests__/projectInputCopies.test.tsx) | ProjectInputs |
| I23 | A resolution survives restart, conflicts and failed writes without hiding a new run | [Resolution RPC](../internal/clef/project_resolution_test.go), [window receipts](../packages/stave/src/controllers/resolveThread.test.ts) | ProjectResolution |
| I24 | Only a successful creation in the original view can hand over the initial selection once | [Creation and return](../packages/ui-react/src/__tests__/projectInputCopies.test.tsx) | ProjectEntry |
| I25 | Manual drafts stay suggestions. Scheduled history leaves approval, main draft and tasks intact | [Execution policy](../packages/stave/src/state/projectExecution.test.ts), [workspace](../packages/ui-react/src/__tests__/projectJourney.test.tsx) | ProjectMode for draft policy, component tests for history |
| I26 | A current question changes attention without granting permission. Only a new live event for an unseen project may notify the user | [Thread, reply and notification tests](../packages/ui-react/src/__tests__/projectJourney.test.tsx), [notice boundaries](../packages/stave/src/di/projectNotices.test.ts) | ProjectAttention |
| I27 | A committed project model applies to compatible new threads only. An existing, explicit or approved selection stays pinned | [Settings and dispatch](../internal/clef/coordination_models_test.go), [Picker interactions](../packages/ui-react/src/__tests__/projectModels.test.tsx), [Proposal choices](../packages/stave/src/di/projectThreadActions.test.ts) | ProjectModels |
| I28 | An automatic turn may only reuse an existing, eligible thread at its original authority. Shadow has no dispatch effect. | [Three turns](../internal/clef/decision_continuity_e2e_test.go), [local IPC](../packages/ui-react/src/__tests__/decisionDaemon.test.tsx) | ProjectDecision |
| I29 | One repair of a PR head requires host consent and a current watch, clean workspace and matching event. A new worker cannot replenish its budget. | [Scheduled repair](../internal/clef/decision_watch_e2e_test.go), [revocation](../internal/clef/decision_repair_guards_test.go), [restart](../internal/bridgeindex/repair_test.go) | ProjectRepair |

The [ProjectJourney model](../formal/clef/ProjectJourney.tla) explores one
local project and one window. Docs has up to two turns with independent
Auto or Full Access choices. API has one Auto turn. Each turn represents
one eligible command. Two writers can attempt a save from the initial
revision. The model tracks the main draft, a Docs draft and a Docs
resolution. It treats each accepted steer as a local draft change. It
models interruption at the observed stop, without a separate stopping
interval. Weak fairness requires each continuously enabled worker service
to run eventually, including expiry if no decision arrives. Settlement
can mean rejection or interruption. It gives no time bound.

In [Projects.lean](../formal/clef/Projects.lean), `Journey.retained_link`
covers arbitrary later assignments. `Journey.overview_refines_thread`
compares the final approval ledgers for any finite decision sequence using
the same verified receipts. The context proofs use identifiers for shared
content and private history. The models assume correct command classification,
request binding and host verification. The tests check actual routing,
challenge matching, restart and output links. Neither model proves provider
behavior, renders a card or establishes equivalence to the implementation.

[ProjectModels](../formal/clef/ProjectModels.tla) covers two windows,
two successful revisions, storage failure, reset and seven selection paths.
The selected value represents a model and effort together. The Lean
`ModelChoice` theorems cover project and provider identity, pinned choices,
first-writer precedence, reset and the stability of an accepted choice.
These checks assume the runtime honors a supported selection.

[ProjectAttention](../formal/clef/ProjectAttention.tla) models two workers
with two runs each, three notification preferences, four views and live,
replayed or secondary-window events. `Attention.answer_scope`,
`Attention.no_consent`, `Attention.one_reply` and `Attention.quiet`
prove the corresponding abstract guard and isolation properties. The
model abstracts the selected question as a matching or mismatched ID.
A matching worker answer resumes only that worker.

[ProjectEntry](../formal/clef/ProjectEntry.tla) follows one selection from
submission through creation, refresh, claim and departure. [ProjectInputs](../formal/clef/ProjectInputs.tla)
interleaves two writers, cancellation, a read, removal and a worker write
attempt. [ProjectResolution](../formal/clef/ProjectResolution.tla) covers
two windows, two runs, up to three committed versions and storage failure.
[ProjectOverview](../formal/clef/ProjectOverview.tla) checks PR status,
freshness, activity, week boundaries and reopening. The Lean namespaces
`Entry`, `Inputs`, `Resolution` and `Overview` cover claim uniqueness,
scope, conditional publication, receipt order and eligibility for arbitrary
identifiers. The finite models treat a successful persistence operation as
atomic. Go tests exercise the storage and RPC paths.

[ProjectDecision](../formal/clef/ProjectDecision.tla) models concurrent local
saves, shadow independence, changed candidates, cancellation and late
responses. [ProjectRepair](../formal/clef/ProjectRepair.tla) models review
and check events, invalidation before and after reservation, redelivery
to the same or another worker and restart. [Lean](../formal/clef/Projects.lean)
proves the selection and scope conditions, preservation of existing rows
across lists of eligible turns and one durable claim across threads.
Those assertions concern the modeled control flow. Tests cover actual wire
formats, execution and storage. A model score alone cannot prove safe intent.

## Verification and operations

Run the settings page and real daemon on a temporary local socket using
fixture credentials and an in-memory stand-in for the OS keychain. The
daemon starts three times. The separate watch tests use controlled GitHub
responses, isolated Git checkouts and scripted worker transports.

```sh
go build -o bin/solird ./cmd/solird
SOLIR_DECISION_E2E=1 pnpm exec vp test run packages/ui-react/src/__tests__/decision* packages/stave/src/decisionPolicy.test.ts
go test -count=1 ./internal/maas/decision
go test -count=1 ./internal/clef ./internal/clef/models ./internal/clef/credentials ./internal/plugins/github ./internal/bridgeindex -run '^Test(Decision|Repair|Binding)'
```

For an authorized live TypeSafe comparison, see the
[private stdin procedure](../.agents/skills/verify-solir/features/keychain-stdin-sync.md).
It uses synthetic prompts and reports label agreement and abstention
without changing a real project's settings.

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
`SOLIR_CUA_ONLY=projectOnboarding,chatControls,superAgent,permissionAuto,permissionFull,projectSuggestions,projectDelivery make test-cua` to exercise
the automatic default, switch to Manual, inspect the inherited limits,
follow up on a read-only task and compare research with an empty edit.
The two permission journeys run the same `make docs-check` command with
a second worker active. Verify that Auto has one host decision and Full
Access has none, and that the command runs exactly once in each case.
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
