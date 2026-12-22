---
name: solir-solution-design
description: Develop and present a substantial Solir system, product, feasibility or migration proposal. Use for recommendations spanning owners, alternatives, cost or permissions. Skip routine fixes, status updates and small local edits.
---

# Present a decision the reader can test

Apply the [workflow](../../../docs/workflow.md#how-a-proposal-reaches-the-user) and [architecture principles](../solir-architecture-taste/SKILL.md). Preserve the requested stage. Analysis is read-only. A proposal can be reviewed without implementing it. Keep one product record when the workflow calls for one. No second approval process.

Start with the question the user is trying to decide. Answer in the user's language. Explain unfamiliar terms through one real action with named actors, inputs and an observable result. Keep that example throughout. Explain the evidence that could change the recommendation.

- For [runtime execution](../solir-agent-runtime/SKILL.md) trace provider calls, retries, workers and cost. For [identity](../solir-agent-identity/SKILL.md) trace who can use what credential and when authority ends. For a visible choice apply [product design](../solir-product-design/SKILL.md). For interruptions use [interaction state](../solir-interaction-state/SKILL.md).
- Before choosing an architecture, trace the same operation in comparable implementations. Cover each product the user names. Check primary sources at pinned revisions, explain the failure path, and show what each comparison changes or rules out in Solir. Follow the [orchestration examples](../solir-agent-runtime/references/peers.md) for agent workflows. Disclose gaps and the checks needed to close them.
- Use the [proposal walkthrough](references/walkthrough.md) for complex work. Choose sections by risk. Give the full useful explanation inline even when a record or companion file exists. Never turn a chapter list or the review command output into the answer.
- Separate what was seen, what code permits, what external contracts promise and what remains a hypothesis. For changing integrations check current primary sources and the installed version. State access limits. Link to concrete local symbols and primary sources next to the claim. Do not infer permission to read secrets, run paid models or publish.
- Before delivery, read the answer without attachments. Could the user describe the first operation, identify the strongest rejected option, predict the failure outcome and tell what would prove you wrong? Repair the first missing link. Recommend one direction and isolate any material decision still open.
