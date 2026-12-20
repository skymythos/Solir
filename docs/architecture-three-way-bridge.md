# Proposal for Feishu, GitHub and Solir clients

**Status** Draft. This proposal extends the [current architecture](architecture.md) and the [existing IM channels](im-plugin-guide.md). It draws on the local coordination approach in [Cindy](https://github.com/makecindy/cindy). The proposed PR watcher, notification routing and full chat bridge remain future work.

## Decisions

| Decision | Proposed contract |
| --- | --- |
| D1. Local connections | Use an outbound Feishu application connection and local GitHub polling. Keep hosted or [self-operated relay](../deploy/byo-relay/README.md) ingress optional. |
| D2. Conversation identity | Route a direct chat, topic or PR notification to a Clef session. Record events once in the session log and attach project and worktree context where needed. |
| D3. Approval boundaries | Verify the owner and a single-use nonce for permitted lower-risk actions. Send private prompts to the owner in group contexts. High-risk requests link to the trusted client using `solir://approve/<id>`. |
| D4. Feishu and Lark | Add streaming CardKit 2.0 cards, inbound deduplication, attachment staging up to 30 MB, notification replies, client takeover and scoped MCP tools. Use the existing large-payload handle boundary. |
| D5. GitHub | Support GitHub.com and Enterprise with a native client, GraphQL reads and rate-aware REST fallback. Resolve credentials through an authorized `gh` installation or host key store. Restrict redirects and require approvals for writes. |
| D6. Background work | Reuse the daemon scheduler for cron and PR tracking. Compare status signatures and refresh sibling conflict information after 45 seconds. Default to `notify_and_draft`. Require explicit enablement for `auto_fix` in a worktree. Allow fast-forward synchronization after a merge only when safe. |
| D7. Shared clients | Expose source badges, PR checks, review threads, follow controls, IM settings and an inbox watermark through Clef and Stave. Use Feishu notifications when a mobile client is offline. |

## Routing and persistence

Map a Feishu application, chat and optional root message to the owning session. Index every outgoing notification by application, chat and message ID. A reply must resolve to the original session and owner before it can start more work. When a user takes over in a client, suppress automatic return messages to the external channel.

Keep local metadata under `SOLIR_HOME`. A proposed private bbolt index stores routes, notification origins, inbound deduplication, file delivery receipts, PR bindings, observation cursors and card nonces. Bound inbound deduplication to ten minutes and 1,000 entries. Reuse delivery receipts across reconnects and distinguish unknown delivery from confirmed success. Keep credentials in host storage.

A PR may be bound to multiple sessions. Normalize the repository host, owner, repository and PR number. Track head SHA, changed checks, reviews, comments, mergeability and conflicts. Coalesce intermediate changes. Notify the owner with the diagnosis, wait for an authorized action in draft mode and route the result back to the same session.

## Milestones and acceptance

1. Extend the existing Feishu connection with chat routes, owner checks, streaming cards, files and tools. Test reconnects, duplicate events, attachment limits and refusal of sensitive actions. Keep the daemon build free of CGO.
2. Add GitHub reads, explicit PR binding, scoped tool access and approved writes. Test enterprise hosts, rate limits, redirects, incremental reads and safe post-merge synchronization.
3. Add scheduled PR observations and notification delivery. Exercise a failed check, a reply from Feishu, a worktree fix and a client takeover without duplicate execution or message loops.
4. Expose the workflow in shared client views and verify unread state, reconnect, review controls and approval deep links across supported hosts.

Hosted webhook ingress, a GitHub App service and native offline push remain outside the first milestone set. The relay is optional. See the [open-core boundary](open-core-boundary.md).
