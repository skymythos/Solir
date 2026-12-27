# Provider investigation map

Resolve symbols against the candidate. Record drift before recommending reuse.

| Boundary | Entry point | Question to answer |
| --- | --- | --- |
| Direct and queued turns | [Clef send](../../../../internal/clef/handlers_session.go), [follow-ups](../../../../internal/clef/follow_up.go) | Can another caller bypass the final admission? Which context survives a queue fallback? |
| Execution | [Structured turns](../../../../internal/clef/handlers_codex_stream.go), [request](../../../../internal/clef/structured_request.go), [approval](../../../../internal/clef/structured_approval.go), [turn lifecycle](../../../../internal/runtime/adapters/structured_turn.go), [router](../../../../internal/runtime/adapters/router.go) | Which handler chooses the profile and model? Can a rate limit cause another attempt under a different identity? |
| Codex | [Adapter](../../../../internal/runtime/adapters/codex_appserver_adapter.go), [worker](../../../../internal/runtime/adapters/codex_worker.go), [turn](../../../../internal/runtime/adapters/codex_turn.go), [reply routing](../../../../internal/runtime/adapters/rpc_worker.go), [official app-server](https://developers.openai.com/codex/app-server/) | Compare worker and thread lifetimes. Inspect acquireWorker, spawnCodexWorker, ensureThread and DropSession. A thread map deletion alone cannot terminate a process. |
| Claude Code | [Adapter](../../../../internal/runtime/adapters/claude_adapter.go), [stream](../../../../internal/runtime/adapters/claude_stream.go), [official authentication](https://code.claude.com/docs/en/authentication) | Check the supported account type, credential owner, prompt stream and control operations independently from Codex. |
| ACP | [Pool](../../../../internal/runtime/adapters/acp_pool.go), [worker](../../../../internal/runtime/adapters/acp_worker.go), [session](../../../../internal/runtime/adapters/acp_session.go), [protocol](https://agentclientprotocol.com/) | Check capabilities and refusal before delivering an in-flight steer. Keep the mounted request when falling back to a queue. |
| Network | [Relay](../../../../internal/sandbox/relay.go), [HTTP](../../../../internal/sandbox/relay_http.go), [headers](../../../../internal/sandbox/relay_headers.go), [proxy](../../../../internal/sandbox/proxy.go) | Can the policy identify the originating project throughout the connection? Does a response get buffered before the first event? |

## Switching the current conversation

Trace the stable Solir session separately from the provider thread, worker and account binding. Compare [default changes and explicit switches](../../solir-agent-identity/references/isolation.md). Hold new dispatch during the handoff. Wait for the active turn to settle and recheck authorization before transferring context. Never retarget unresolved work or reuse a worker with stale authority.

For Codex, check the native resume receipt against the intended thread and destination account. Publish the new binding once, only for the current request and grant. If native recovery is unavailable, offer a reviewed context handoff in the same Solir conversation. Identify any missing context. Do not silently start a blank thread, resend a turn or claim a full resume from recent text.

For live proof use two authorized accounts and a harmless detail from the prior turn. Check the next send's actual account and answer, unchanged Solir session ID, one new turn and no change to a second chat. A retained transcript, fixture reply or changed quota label alone cannot prove provider continuity.

## Counterexamples

- A turn is accepted but there is no active adapter. Compare with a transport timeout after submission. For the first, verify queue order and exactly one eventual submission. For the second, prove there is no automatic replay. Repeat across restart.
- A worker continues across two turns but its environment is set only at spawn. Prove how the second turn gets fresh authority and the first loses it. An identifier in an HTTP header supplied by a child cannot establish the caller.
- An HTTP success contains an invalid stream, a partial event, a tool call or a failed terminal status. Count provider attempts separately from turns. Preserve partial output and suppress unsafe automatic follow-ups.
- A slow reader fills buffers. Bound bytes per event, parallel streams and cancellation time. Report memory per stream times concurrency plus parser and transport overhead. Measure end-to-end delay and relay-only overhead with separate controls.
