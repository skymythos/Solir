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

## Workspace and panels

Workspace operations resolve the project directory or a session's Git worktree. Sessions operating directly on the same directory see the same files. Use an isolated checkout for independent writes. Forks select the current directory, reuse an existing checkout or request a new worktree. Invalid isolation requests fail before a session is registered.

The sidebar navigates projects and sessions. Each session's tool tabs, selected tab and layout live together in its Stave view. The location key includes the execution environment, cluster, remote workspace, path, project and session. Switching locations keeps drafts and pending edits separate. A tab identifies a resource. Closing a terminal tab and stopping its process are separate operations. Side chat uses another daemon session and its ordinary transcript.

`WorkbenchPanel` renders the selected tool in split or full mode. A detached window uses the same `WorkbenchTabBody`. The [host component mapping](native-components.md) describes how Tauri attaches native views.

## Transport, storage and trust

- `proto/solir/clef/v1` defines the wire contract. A frame carries a one-byte kind, a four-byte big-endian payload length and up to 16 MiB of payload. `internal/bus` and `packages/protocol` implement framing.
- Standalone `slr` uses the daemon's Unix socket. A desktop host uses a private sidecar handshake. The host supplies secrets over its private channel. Device approvals use the trust boundary in `internal/auth` and the native authorization surface.
- `internal/clef/state_persist.go` saves metadata and the orchestration snapshot. `internal/statefile` serializes protocol records through ProtoJSON and atomically replaces private files. On restart the daemon loads recorded sessions, merges log counters and refuses unreadable metadata. Search indexes and window layouts are derived data.
- The sandbox owns process creation, path grants and protected paths. The host must explicitly grant discovery. The daemon owns PTY lifetime. Browser guests belong to their host. Update verification lives in the daemon and `crates/pqc-updater`.

## Reference

[Client invariants](standards/stave-invariants.md) · [Localization](i18n-architecture.md) · [IM channels](im-plugin-guide.md) · [Collaboration proposal](architecture-three-way-bridge.md) · [Verification](../CONTRIBUTING.md)
