---
name: solir-agent-identity
description: Evaluate or change Solir account discovery, provider login reuse, OAuth renewal, account switching, revocation, project isolation and credential-bearing relay boundaries. Use when authority changes, even if the edit looks like configuration.
---

# Establish who can spend whose quota

Follow the [workflow](../../../docs/workflow.md), [trust rules](../solir-architecture-taste/SKILL.md) and [interaction state](../solir-interaction-state/SKILL.md). Use the [two-project exercise](references/isolation.md) with the same actors throughout the proposal and verification. See [agent runtime](../solir-agent-runtime/SKILL.md) for execution and transport.

- Separate discovering an installation, observing sign-in, reading credentials, authorizing a project and spending quota. Never infer one grant from another. Reading a password-equivalent file is unnecessary for a design review. Check the official provider contract, version, date, deployment model and client eligibility before promising reuse.
- Draw the actual path for access and renewal credentials, local capabilities, redacted metadata and user content. Distinguish no file copy, no upstream token visible to a child, no additional stored credential and no additional sign-in. Identify the remaining power of a local grant and how a sibling process could try to reuse it.
- Determine the single renewal writer for each registration and session across processes. Native login and Solir-owned authorization may have different custodians. Never race a provider's rotating token. Model expiry, failed persistence, concurrent waiters, logout winning over refresh, restart and revoked access.
- Derive identity from trusted state at admission. Bind the account and workspace, project, grant version, session and run. Recheck before the external effect. Keep identity changes separate from same-account token rotation. Preserve unresolved messages without moving them to another account.
- Distinguish changing a project default from explicitly switching the current conversation. Keep the Solir session, history, reading position and unsent draft on an explicit switch. Confirm the destination and context disclosure before crossing a workspace boundary. Project access alone does not authorize history transfer. Follow the [switch cases](references/isolation.md) and [runtime handoff](../solir-agent-runtime/references/turns.md#switching-the-current-conversation).
- Keep provider secrets out of WebView, ordinary RPC, arguments, telemetry, evidence and the sandbox. Preserve the existing native vault and private host boundary. Report actual data egress and remaining limitations, including requests already received upstream.
