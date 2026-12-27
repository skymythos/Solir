# Solir architecture

`solird` owns sessions and execution. Clef carries typed messages between the daemon and its clients. Each Stave instance owns one window's interaction state. The host supplies device capabilities.

```text
React canvas or native controls -> Stave -> Clef -> solird
                                      ^               |
                                      |               v
                                   events <- session log and runtime adapters
slr --------------------------------------> Clef
```

## Ownership

| State | Owner | Lifetime |
| --- | --- | --- |
| Project directories, session membership, profile and runtime selection | `internal/clef` | Saved under `$SOLIR_HOME/meta` |
| Conversation events and attachment handles | `internal/sessionlog` | Per-session JSONL with derived summaries and a rebuildable search index |
| Runtime threads, active processes, cancellation and PTYs | Daemon session loop, adapters and sandbox | Live execution, scoped to a session |
| Worktree creation, ownership and cleanup | `internal/isolation` and Clef session lifecycle | An isolated checkout remains while another session uses it |
| Active navigation, viewport, drawer and detached windows | One Stave object graph per window | Window lifetime |
| Drafts, quotes, pending uploads, edited documents and panel layout | Stave session views | In memory per location and session. Restorable panel state and widths use host storage |
| Native views, key storage, clipboard and browser guests | Host implementations of `packages/native-spec` | Host or device lifetime |

## Stave boundaries

A window's composition root creates the store, binds session views and connects its dispatcher to the controller registry. Controllers receive the existing store through their context. They read selectors and apply patches without constructing another store. The lifecycle of a background view stays tied to its location and session key.

| Owner | Responsibility | Allowed Stave dependencies |
| --- | --- | --- |
| `types` | Shared values, immutable identifiers and pure parsers | Other value modules |
| `intents` | External input, normalization and the parsed command contract | Values and pure input helpers |
| `state` | View data, projections, subscriptions and storage | Values and state helpers |
| `controllers` | Calls to Clef and native services, receipts and error handling | Parsed intent types, state operations and service clients |
| `di` | One object graph per window | Construction and wiring |

For example, `project.saveMemory` parses a project ID, content and optional expected revision. The controller issues one write. The memory projection applies the receipt to that project alone. A rejected revision leaves the last saved snapshot available. A separate window keeps its own pending actions and subscriptions.

Dependency-cruiser checks direct imports. The [architecture harness](../CONTRIBUTING.md#review-architecture-changes) also follows runtime imports through intermediate files and nested directories. Of the three layers `controllers`, `intents` and `state`, only controllers may reach another layer at runtime, and their target must be a state operation. Store construction and session view binding belong to composition.

File selection and completeness checks need only the read-only document collection, selected tab or tool options in [fileDocument.ts](../packages/stave/src/types/fileDocument.ts). Opening a document and retaining a pending close belong to [fileDocuments.ts](../packages/stave/src/state/fileDocuments.ts). The [workspace shell](../packages/ui-react/src/components/shell/SolirWorkspace.tsx) composes the sidebar, workbench and primary views. The command palette reads the shared search index without loading the settings UI.

## Deadlines and receipts

Business code selects an operation and propagates caller cancellation. The transport, expiry or resource owner chooses its time limit. Only a correlated reply, event or observed condition can confirm success. A deadline may reject, request reconciliation, trigger cleanup or refresh a view.

- The [Clef client](../packages/stave/src/clef/client.ts) associates replies with pending request IDs. [RPC deadlines](../packages/stave/src/clef/deadlines.ts) select budgets by operation and request. Expiry removes the pending entry, so a late reply cannot complete another call. After an uncertain send, [sendWithReceipt](../packages/stave/src/controllers/sendReceipt.ts) checks the same session and idempotency key. An inconclusive lookup keeps a pending receipt for recheck without resubmitting the prompt.
- [StaveScheduler](../packages/stave/src/scheduler/index.ts) owns named delays, periodic view refresh and recorded expiration times. Cancel the returned handle on replacement or disposal. A completion notice uses the recorded completion time even if its component remounts. Only the [clock](../packages/stave/src/scheduler/clock.ts) arms raw web timers.
- The daemon uses named context budgets at each boundary, including [Clef](../internal/clef/deadlines.go), [runtime adapters](../internal/runtime/adapters/deadlines.go) and [sandbox execution](../internal/sandbox/deadlines.go). Approval expiry comes from its authoritative deadline. Command durations are parsed at entry. A timer may prompt a process status check or force retirement. Process exit requires an actual wait result.
- Desktop [native waits](../apps/desktop/src-tauri/src/native_wait.rs) check process and channel results. A [detached tab](../apps/desktop/src-tauri/src/delight/binding.rs) must acknowledge the current binding before the host shows it. The [speech receipt](../apps/desktop/native/solir-speech/Receipt.swift) accepts a single on-time result and rejects stale completion. Cover successful, late, cancelled and unrelated operations with deterministic fixtures.

## A conversation

A project identifies a repository or collection of directories. A session identifies a conversation. A session can exist without a project or an agent profile. An agent profile supplies identity, instructions and a preferred tool. A runtime adapter owns any provider-specific thread it needs. The Solir session is the address for history, operations and events across runtime changes.

1. The UI dispatches a typed intent. Stave parses external input at the intent boundary. A blank composer has no session ID. The first prompt or attachment requests a session from the daemon, sharing an in-flight creation for the same target.
2. A send carries the session ID and prompt options. Clef carries the idempotency key on the RPC envelope. The daemon checks session membership and archive status and derives the project from the session.
3. The daemon records the user event and returns a run ID and event sequence. A repeated submission with the same key in that session reuses the recorded receipt. Stave reconciles optimistic messages by that key, including when it reloads history.
4. For local execution, `internal/supervisor.SessionLoop` serializes turns per session. The gateway handles policy, hooks, approvals and checkpoints. The adapter router selects a structured runtime or CLI path. Agent processes run through `internal/sandbox`. Remote sessions use the connector.
5. Clef publishes updates. Stave applies ordered deltas and React subscribes to the relevant slices or block IDs. An inactive conversation can receive its own updates without changing the foreground selection.

A turn is one interaction. Its run ID correlates execution, blocks and checkpoints. A task is an optional scheduled or dependency-tracked unit of work. Ordinary chat can execute without a task. A project coordinator can dispatch child sessions. The project main chat retains its read-only execution boundary.

### Continuity and changes to history

`internal/sessionlog` owns ordering and replay. It reads active and compressed shards backwards from an exclusive sequence cursor. Stave merges pages by block ID and sequence and keeps pending receipts at the end. The session epoch identifies the current history. A rewrite invalidates outstanding pages and their scroll anchors. A normal append can coexist with an older page read.

An edit or retry uses the local `SESSION_REVISE` operation. The daemon checks the reviewed revision, prompt sequence, block, destination and queue before replacing the prompt and its suffix. The log records the new prompt and receipt in the replacement history. Recovery finishes an interrupted shard replacement before replay. The new epoch drops superseded checkpoints and runtime handles. Editing history leaves workspace files in place. Restoring files is a separate operation.

Retry can keep the previous answer. The log stores the inactive suffix in a private digest-addressed file and records its digest on the original prompt. Selecting an answer restores the corresponding later turns, advances the epoch and invalidates the displaced runtime tip. It leaves files in place and spends no model turn. Clef admits selection only for the reviewed local conversation, receiver and prompt while idle. Each prompt can have 32 versions. The store caps each suffix at 32 MiB and the archive at 128 MiB and 512 files. Recovery traces nested references before removing unreachable versions. The `ResponseHistory` model covers cancellation, stale versions, exclusive selection and replay.

Generated images, app resources and offloaded event payloads use the existing session attachment store. Reads stay inside the owner's directories and require a bounded regular file matching the digest. The native transcript exporter walks pages against one revision and epoch, resolves offloaded messages, includes attachment labels and stops on a missing page or a changed conversation. A thread link identifies an existing conversation and optional block. A separate conversation window binds to that local session with its own view lifetime. Neither operation copies a conversation to another environment.

A branch records a parent, epoch and turn boundary. An ordinary branch inherits complete turns up to that point. Each inherited prompt keeps its source for read-only review. Reusing an independent directory gives the branch read access. A new writable branch starts with the current tracked files. If a linked conversation later requests editing, the review identifies its source worktree and pins that baseline. Confirmation creates a separate copy from the selected starting point and refuses changed source files. A side chat starts with an empty visible transcript and a private origin. Its text fallback is bounded to the latest 50 parent turns and 16 KiB. A queued follow-up moves under both queue locks after the daemon matches the item, text and run. The daemon saves both queues together before announcing the transfer.

The local Codex adapter can resume a completed thread or fork it at the last retained turn. The private log keeps the thread and turn identifiers, an account and workspace digest and the execution scope. A matching resume checks the native tip and submits only the current input. An identity mismatch or unexpected tip stops the send. Conversations without a reusable native binding use the reviewed transcript path. Native identifiers and account bindings stay out of transcript pages and panel storage.

## Workspace and panels

Workspace operations resolve the project directory or a session's Git worktree. Sessions operating directly on the same directory see the same files. Use an isolated checkout for independent writes. Forks select the current directory, reuse an existing checkout or request a new worktree. Invalid isolation requests fail before a session is registered.

The sidebar navigates projects and sessions. Each session's tool tabs, selected tab and layout live together in its Stave view. The location key includes the execution environment, cluster, remote workspace, path, project and session. Switching locations keeps drafts and pending edits separate. A tab identifies a resource. Closing a terminal tab and stopping its process are separate operations. Side chat uses another daemon session and its ordinary transcript.

`WorkbenchPanel` renders the selected tool in split or full mode. A detached window uses the same `WorkbenchTabBody`. The [host component mapping](native-components.md) describes how Tauri attaches native views.

Side chat tabs project the child session's Stave view over the shared connection and event store. The child owns its draft, attachments, run, questions and queue. Selecting a tab leaves the main conversation selected. Closing a saved tab keeps the conversation available in the parent's side chat list. Returning an answer inserts it into the main draft for review.

Turn review uses the before and after Git trees captured for a verified local copy. Last Turn resolves a completed run. A message link, diff hunk or restored snapshot tab names a particular run and file version. Clef checks session membership, inherited provenance and checkpoint availability before reading that tree. A missing version stays unavailable. Snapshot reads carry no mutable review revision and never open the current file as a substitute.

### Files and comparisons

The local terminal source list also supplies the workbench's extra roots. Listing files, following a breadcrumb or comparing several repositories opens no terminal. Clef resolves each opaque root against the current linked set and checks the independent checkout again for each request. Extra roots, committed trees and historical pull request versions carry no writable review revision. A commit comparison requires an ancestor of the displayed checkout and uses its first parent or the empty tree. GitHub file links use the tracked path and a full commit ID. PR version reads require a commit and parent from the reviewed PR and recheck the head and base before delivery. Discussion writes stay on the current review.

The file editor keeps one draft per document. Markdown formatting edits its source selection. CSV and TSV edits preserve untouched cell spelling, short rows and record endings. Structured edits address existing Word text runs and editable spreadsheet cells. Clef reparses the bounded Office package from the verified copy and checks its revision and each requested field before replacing the file. Formulas and unsupported structures remain protected. Editing a linked file or supplying a stale revision cannot write the primary checkout.

### Browser ownership

The desktop host owns the browser profile. Only a local user tab can manage it. WebKit binds user navigation to a committed document. Taking over an agent-controlled document alone grants no download, device or extension privileges. Per-origin decisions inherit the profile defaults. The host checks the initiating frame and every redirect of a user download. It asks for a location by default and forces a prompt on cross-site or sensitive targets. A download owns a private staging directory and publishes by exclusive rename. Cancel, a revoked permission and tab teardown release the transfer. History removal preserves completed files.

The extension manager checks locally installed Safari web extensions, their signatures and their requested permissions. The user chooses each extension, reviews its access and can pin, disable or remove it. Closing or navigating a tab revokes the old grant. The floating composer uses the same session draft as the conversation. Adding a page is an explicit action.

### Conversation tools

Summary uses the current session's plan, approvals, changes, rooms and tool state. Resizing the summary leaves the workspace tabs in place. Narrow layouts open it as a dialog. Sources and Outputs merge loaded blocks with compact history pages pinned to the active epoch. The source of a message, a result in history and a background command all navigate by block ID. In-chat search uses RE2 and returns UTF-16 ranges for the renderer. Stave discards results for superseded queries and loads earlier pages on demand.

Each composer owns its text, attachments and references. A chat excerpt requires an explicit selection within the project and execution environment. Browser references omit credentials, queries and fragments. Large pastes remain editable. Sending snapshots the references together with the draft. A late receipt can clear only the submitted version.

Image annotations retain the original in the open draft. Saving produces a new rendered attachment and numbered directions. Reopening or discarding the editor leaves the sent image intact. Application cards read a resource from the originating MCP connection. A sandboxed frame with an opaque origin receives the tool result. A user can review a proposed link or draft change. A changed draft invalidates the review. Pause, tab closure or a new attachment discards the frame.

The local daemon owns versioned memory preferences and response feedback. Memory use is set before the first prompt. A generation change applies to the matching Codex worker or a later start. Reading its summary requires the live account and workspace binding. Feedback stays local. IDE context comes from the selected workbench editor and eligible open paths. The user reviews it before sending. A changed document, selection, session or draft requires another review.

Clef serializes goal accounting and follow-up delivery for each conversation. A queue entry with an uncertain delivery first checks the session log for its receipt. Retrying an unconfirmed entry requires a local decision. Admitted follow-ups take priority over another goal turn. A goal keeps its objective, revision, usage and budget across restarts. Only the running daemon holds the permission to continue. It checks the account, workspace, role and grants before each admission. The budget applies between turns, so the last turn can exceed it. Missing reliable usage, a failed run or a restart pauses further work.

Background terminals belong to the runtime's account and thread. The adapter rechecks the displayed process set before stopping the selected handles. Stop all uses those handles individually. A newer process cannot join an earlier stop request. A process links back to a logged command only when its item, turn, working directory and command match. The workbench terminal retains its own PTY lifecycle.

Pull request review uses the project's GitHub origin and the selected checkout's branch. The activity view combines discussions, reviews, commit summaries and timeline events. Opening Files requests patches for the displayed comparison. Clef verifies the repository, checkout, base, head and changed paths before returning the patch data. The read-only renderer anchors discussions on the original or modified line. Opening a local file is a separate action. Adding checks or a comment with optional guidance to the composer creates a removable draft reference. A local user can explicitly post a reply, resolve a discussion or reopen it. Each update rechecks the viewer, pull request, head, thread, revision and permissions. The gateway makes one mutation and reads the discussion again to verify the receipt. A lost receipt leaves the draft available for manual review. This path cannot push, merge or create a pull request.

## Transport, storage and trust

- `proto/solir/clef/v1` defines the wire contract. A frame carries a one-byte kind, a four-byte big-endian payload length and up to 16 MiB of payload. `internal/bus` and `packages/protocol` implement framing.
- Standalone `slr` uses the daemon's Unix socket. A desktop host uses a private sidecar handshake. The host supplies secrets over its private channel. Device approvals use the trust boundary in `internal/auth` and the native authorization surface.
- `internal/clef/state_persist.go` saves metadata and the orchestration snapshot. `internal/statefile` serializes protocol records through ProtoJSON and atomically replaces private files. On restart the daemon loads recorded sessions, merges log counters and refuses unreadable metadata. Search indexes and window layouts are derived data.
- The sandbox owns process creation, path grants and protected paths. The host must explicitly grant discovery. The daemon owns PTY lifetime. Browser guests belong to their host. Update verification lives in the daemon and `crates/pqc-updater`.

## Reference

[Client invariants](standards/stave-invariants.md) · [Localization](i18n-architecture.md) · [IM channels](im-plugin-guide.md) · [Collaboration proposal](architecture-three-way-bridge.md) · [Verification](../CONTRIBUTING.md)
