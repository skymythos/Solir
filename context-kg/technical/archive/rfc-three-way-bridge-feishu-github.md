---
type: Architecture Decision
title: Three-Way Bridge RFC Summary (Feishu/Lark x GitHub x Solir Clients)
description: English summary of the retired draft RFC proposing unified Feishu/Lark, GitHub PR tracking, and client convergence on sessionlog.Store.
tags: [rfc, feishu, github, bridgeindex, scheduler, superseded]
status: deprecated
deprecated_reason: Draft design superseded by shipped implementations under internal/plugins/{feishulark,slack,github}, internal/clef/im_bridge.go, internal/bridgeindex/, and internal/scheduler/.
superseded_by: /technical/contracts/im-and-github-plugins.md
lifecycle:
  archive:
    effective_period: "2026-12-10 to 2026-12-20"
    reason: Core RFC ideas shipped in Stage 2/3 plugins and unified desktop; original draft Chinese file retired under Zero-CJK policy.
    replacement: /technical/contracts/im-and-github-plugins.md
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: im-bridge
    resource: ../../../internal/clef/im_bridge.go
    title: Active Clef IM Approval Bridge
---

> **Effective Period**: 2026-12-10 to 2026-12-20 (`status: deprecated`). Replaced by [Signed Enterprise IM & GitHub Plugin Contract](/technical/contracts/im-and-github-plugins.md).

# RFC Summary: Three-Way Bridge (Feishu/Lark x GitHub x Solir Clients)

Historical draft capturing 7 design decisions (D1–D7) to replace passive webhook-only IM handling on the retired v0.1 `supervisor.Engine` (`internal/im`) with Clef `Session` + `sessionlog.Store` convergence:

| ID | Topic | Historical Decision | Invariant |
| --- | --- | --- | --- |
| **D1** | Direct vs Relay Transport | Local-first direct WebSocket (Feishu/Lark) and GitHub API polling with pluggable `deploy/byo-relay` extension seam. | `INV-13` |
| **D2** | Single Source of Truth | Converge IM threads, PR watches, and client chats onto `sessionlog.Store` JSONL logs with optional worktree binding. | `INV-05`, `INV-08` |
| **D3** | Risk-Tiered IM Approvals | Low/medium confirmations via signed interactive cards (`owner_open_id` + nonce); high/critical actions require client `Ed25519` dual-signing. | `INV-09` |
| **D4** | Feishu/Lark Depth | Long-connection messaging, streaming cards, `solir://` >64 KiB attachment offloading, notification origin back-links, anti-leak client takeover. | `INV-08`, `INV-12` |
| **D5** | Native GitHub & GHE | Pure-Go GraphQL/REST client, same-origin redirect defense, `gh` -> Keychain PAT fallback, approval-gated write tools. | `INV-12`, `INV-13` |
| **D6** | Background Scheduler | PR follow watches (signature diff + sibling conflicts), post-merge fast-forward sync, `notify_and_draft` default with opt-in `auto_fix`. | `INV-05`, `INV-09` |
| **D7** | Shared UI & Offline Fallback | Expose controls via Clef Protobuf RPCs and `@solir/stave` without expanding `NativeModules`. | `INV-01`–`INV-10` |

Proposed pure-Go `bbolt` buckets (`im_routes`, `im_notification_origins`, `im_inbound_dedupe`, `im_file_delivery`, `pr_session_refs`, `github_observations`, `card_nonces`) and anti-leak takeover guards fed into the active implementations under `internal/bridgeindex/`, `internal/scheduler/`, `internal/plugins/{feishulark,slack,github}/`, and `internal/projects/github.go`.
