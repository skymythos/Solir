---
type: Interface Contract
title: Signed Enterprise IM & GitHub Plugin Contract
description: Defines active Feishu/Lark, DingTalk, Slack, and GitHub plugin integration contracts over Clef Session, localized im.json cards, and INV-09 redline approval gates.
tags: [contract, plugins, im, feishu, slack, github, inv-09]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: im-bridge
    resource: ../../../internal/clef/im_bridge.go
    title: Clef IM Approval Bridge
  - id: im-i18n-en
    resource: ../../../packages/i18n/locales/en-US/im.json
    title: Canonical IM Card Message Catalog
---

# Signed Enterprise IM & GitHub Plugin Contract

Enterprise IM channels and GitHub PR workflows run as signed plugins under `internal/plugins/` wired directly into `internal/clef/im_bridge.go`, `internal/bridgeindex/`, and `internal/scheduler/`.

## Active Plugin Surfaces

| Plugin / Package | Responsibility | Key Security Invariants |
| --- | --- | --- |
| `internal/plugins/feishulark/` | Feishu / Lark channel transport, interactive cards, and route binding | Owner identity verification, single-use confirmation nonces, zero plaintext secret persistence |
| `internal/plugins/dingtalk/` | DingTalk Stream messages and cards | Owner and action checks at the IM bridge |
| `internal/plugins/slack/` | Slack channel transport, Block Kit approval cards, and route binding | Same signed plugin manifest & capability consent gate (`Ed25519 + ML-DSA-87`) |
| `internal/plugins/github/` & `internal/projects/github.go` | PR status/details/changes inspection, issue listing, session PR references, and controlled write tools | Same-origin redirect defense, host-aware `github.com` / GHE support, high-risk merge gated behind `INV-09` |
| `internal/clef/im_bridge.go` | Maps inbound plugin callbacks to Clef approval waiters, decision gates, and default local project binding | `high` and `critical` risk host approvals can never be approved via IM callback regardless of channel settings |
| `internal/bridgeindex/` & `internal/scheduler/` | Pure-Go `bbolt` derived index buckets and scheduled background orchestration | Zero SQLite, zero CGO; `solir://` content-addressed attachment offloading (>64 KiB) |

## Localization & Trust Boundaries

- **Single-Source IM Cards**: All outbound IM approval cards render via `packages/i18n/embed.go` (`locales/*/im.json`), verified by Gate 1 and Gate 2 of `scripts/check-i18n.mjs`.
- **Two-Tier Trust Gate**: Plugin mutations, connection tests, material transfers, local takeover and mutating GitHub PR operations are classified as `TrustLocalHostOnly` in `internal/clef/trust_policy.go` and blocked for remote `iroh-p2p` peers.
- **Redline Enforcement (`INV-09`)**: Low/medium-risk confirmations may wake waiting approval channels after policy checks; `high` and `critical` risk approvals require a signed decision in a local Solir client.

## Related Concepts

- [Single-Source i18n Architecture](/technical/architecture/i18n-single-source.md)
- [Archived SkyBot v0.1 IM Plugin Guide](/technical/archive/skybot-v0-1-im-plugin-guide.md)
- [Archived Three-Way Bridge RFC Summary](/technical/archive/rfc-three-way-bridge-feishu-github.md)
