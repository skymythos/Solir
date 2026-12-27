# Same account, two independent projects

Use projects S and T with the same filesystem path, account A, and a second account B with a different workspace. Test equal display labels. Include an old draft, a queued message, a detached window and a worker reused by two turns. These are proposed checks, never prior evidence.

| ID | Competing events | Expected S | Expected T or external control |
| --- | --- | --- | --- |
| grant | Detect A, cancel S authorization, try a remote caller | No authority or upstream request | T remains ungranted |
| refresh | Both need the same renewal during an active native login | One writer per renewable session, validate S again | T independently rechecks its grant. No second rotation |
| default | Change S default to B while an A item dequeues | New chats inherit B. Existing chats and queued work stay with A. Pause unavailable A work | T and native sign-in stay unchanged |
| switch | Explicitly switch one S chat to B and ask about an earlier turn without repeating its details | Verify B's grant and scope of context sharing. After verified recovery, keep the same Solir session ID, transcript, scroll and draft. Only the next explicit send uses B | A second view agrees. Other chats, project defaults, T and native sign-in stay unchanged |
| switch-running | Request B during an A reply with an A message queued | Let the current turn finish under A. Allow cancellation while waiting. Never silently forward the queued item, draft or outstanding tool approvals to B | No duplicate send or second writer from another view |
| switch-denied | Decline disclosure, revoke B or fail recovery before commit | Keep A selected and unsent content intact. Block sends if A is unavailable. Offer retry or a reviewed handoff when appropriate | No new chat, unauthorized history transfer or automatic replay |
| switch-stale | Lose a switch receipt, restart or replace B with another choice | Reconcile the binding before sending. Ignore late receipts for superseded requests or grants | No unrelated session, project or window changes account |
| revoke | Remove S permission before dispatch, after headers and after a partial response | Block new admissions, cancel local work, preserve the known receipt or uncertainty | T keeps its stream and account grant |
| disconnect | Disconnect A while a refresh is completing in a different window | Late success cannot restore access | T also pauses for A. B remains usable |
| crash | Host dies after rotation or after an unacknowledged send | Reconcile from the authority and durable receipt before retrying | No resurrection of stale leases or provider sessions |
| escape | Reuse another run's route or authority and try sibling directories | No out-of-scope files, session IPC, credentials or forwarding | No new access for terminals, plugins or remote clients |

Inspect [auth import](../../../../internal/sandbox/layout.go), [profile selection](../../../../internal/sandbox/profiles.go), [request identity](../../../../internal/clef/structured_request.go), [native bridge](../../../../apps/desktop/src-tauri/src/bridge.rs), [trust classification](../../../../internal/clef/trust_policy.go), [thread scope](../../../../internal/clef/thread_scope.go) and [queue admission](../../../../internal/clef/follow_up.go). Verify the model gap against the [formal map](../../verify-solir-formal/references/code-to-spec-map.md).

For Codex compare [native storage](https://developers.openai.com/codex/auth/), [plan authorization](https://developers.openai.com/siwc/token-sharing-open-source/), [renewal](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions), [app-server setup](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) and [limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations). Check the actual account and deployment eligibility separately. A working inference with a locally available token cannot establish a supported third-party renewal contract.
