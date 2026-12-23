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

A branch records a parent, epoch and turn boundary. An ordinary branch inherits complete turns up to that point. Each inherited prompt keeps its source for read-only review. Reusing an independent directory gives the branch read access. A new writable branch starts with the current tracked files. If a linked conversation later requests editing, the review identifies its source worktree and pins that baseline. Confirmation creates a separate copy from the selected starting point and refuses changed source files. A side chat starts with an empty visible transcript and a private origin. Its text fallback is bounded to the latest 50 parent turns and 16 KiB. A queued follow-up moves under both queue locks after the daemon matches the item, text and run. The daemon saves both queues together before announcing the transfer.

The local Codex adapter can resume a completed thread or fork it at the last retained turn. The private log keeps the thread and turn identifiers, an account and workspace digest and the execution scope. A matching resume checks the native tip and submits only the current input. An identity mismatch or unexpected tip stops the send. Conversations without a reusable native binding use the reviewed transcript path. Native identifiers and account bindings stay out of transcript pages and panel storage.

## Workspace and panels

Workspace operations resolve the project directory or a session's Git worktree. Sessions operating directly on the same directory see the same files. Use an isolated checkout for independent writes. Forks select the current directory, reuse an existing checkout or request a new worktree. Invalid isolation requests fail before a session is registered.

The sidebar navigates projects and sessions. Each session's tool tabs, selected tab and layout live together in its Stave view. The location key includes the execution environment, cluster, remote workspace, path, project and session. Switching locations keeps drafts and pending edits separate. A tab identifies a resource. Closing a terminal tab and stopping its process are separate operations. Side chat uses another daemon session and its ordinary transcript.

`WorkbenchPanel` renders the selected tool in split or full mode. A detached window uses the same `WorkbenchTabBody`. The [host component mapping](native-components.md) describes how Tauri attaches native views.

Side chat tabs project the child session's Stave view over the shared connection and event store. The child owns its draft, attachments, run, questions and queue. Selecting a tab leaves the main conversation selected. Closing a saved tab keeps the conversation available in the parent's side chat list. Returning an answer inserts it into the main draft for review.

Turn review uses the before and after Git trees captured for a verified local copy. Last Turn resolves a completed run. A message link, diff hunk or restored snapshot tab names a particular run and file version. Clef checks session membership, inherited provenance and checkpoint availability before reading that tree. A missing version stays unavailable. Snapshot reads carry no mutable review revision and never open the current file as a substitute.

## Transport, storage and trust

- `proto/solir/clef/v1` defines the wire contract. A frame carries a one-byte kind, a four-byte big-endian payload length and up to 16 MiB of payload. `internal/bus` and `packages/protocol` implement framing.
- Standalone `slr` uses the daemon's Unix socket. A desktop host uses a private sidecar handshake. The host supplies secrets over its private channel. Device approvals use the trust boundary in `internal/auth` and the native authorization surface.
- `internal/clef/state_persist.go` saves metadata and the orchestration snapshot. `internal/statefile` serializes protocol records through ProtoJSON and atomically replaces private files. On restart the daemon loads recorded sessions, merges log counters and refuses unreadable metadata. Search indexes and window layouts are derived data.
- The sandbox owns process creation, path grants and protected paths. The host must explicitly grant discovery. The daemon owns PTY lifetime. Browser guests belong to their host. Update verification lives in the daemon and `crates/pqc-updater`.

## Reference

[Client invariants](standards/stave-invariants.md) · [Localization](i18n-architecture.md) · [IM channels](im-plugin-guide.md) · [Collaboration proposal](architecture-three-way-bridge.md) · [Verification](../CONTRIBUTING.md)
