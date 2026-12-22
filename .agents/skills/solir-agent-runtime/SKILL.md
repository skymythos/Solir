---
name: solir-agent-runtime
description: Trace or design Solir provider execution, Codex app-server, Claude Code and ACP adapters, steering, queues, sandbox workers, provider transport and performance. Use for runtime behavior, not cosmetic transcript changes.
---

# Follow the actual turn

Use the [workflow](../../../docs/workflow.md) and [solution walkthrough](../solir-solution-design/SKILL.md) at the requested stage. For credential reuse or scope changes also apply [agent identity](../solir-agent-identity/SKILL.md).

For orchestration proposals, compare [Orca, Herder and T3 Code](references/peers.md) on the same operation before choosing an owner. Include the first divergence on interruption or recovery. A native CLI login, a token broker and a request proxy grant different powers to a worker.

1. Trace one direct send and one indirect send from Stave to the Clef handler, admission, adapter, sandbox driver, provider stream, durable turn receipt and visible queue. Distinguish accepting a turn from dispatching it, receiving headers, seeing a delta and completing it.
2. Follow [provider boundaries](references/turns.md) for the relevant runtime. Check current code and the installed version against primary documentation. Distinguish provider support, observed behavior and a proposed integration. A mocked adapter cannot prove a live account works. Never invoke paid tools to complete a plan.
3. Name the process, worker key, private directories, native thread, caller and owner of each retry. Inspect fallback, cancellation, cleanup and resumed or detached windows. Demonstrate which previous resources cannot be reused after a change.
4. Compare the same prompt, history, model, effort, mounts and tool policy. Count CLI launches, model attempts, tool round trips, input and output tokens, retries and peak live workers. Measure cold start and first visible delta separately from completion. Show the sample size and unmeasured costs.
5. Preserve the sandbox and local trust guards. For implementation select the affected model and live checks through the workflow. Report what ran, evidence IDs and remaining gaps. Revoke temporary grants on all exits.
