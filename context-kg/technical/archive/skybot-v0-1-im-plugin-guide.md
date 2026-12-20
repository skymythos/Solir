---
type: Interface Contract
title: SkyBot v0.1 IM Plugin Guide (Superseded)
description: Historical adapter guide for the retired v0.1 internal/im/plugin.go interface and skybot im simulate command.
tags: [skybot, v0-1, im, plugins, superseded]
status: deprecated
deprecated_reason: Retired internal/im package replaced by signed plugins under internal/plugins/{feishulark,slack} and internal/clef/im_bridge.go.
superseded_by: /technical/contracts/im-and-github-plugins.md
lifecycle:
  archive:
    effective_period: "2026-12-09 to 2026-12-20"
    reason: Replaced by signed Clef IM plugins using single-source packages/i18n/embed.go im.json cards and INV-09 redline enforcement.
    replacement: /technical/contracts/im-and-github-plugins.md
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: im-bridge
    resource: ../../../internal/clef/im_bridge.go
    title: Active Clef IM Approval Bridge
---

> **Effective Period**: 2026-12-09 to 2026-12-20 (`status: deprecated`). Replaced by [Signed Enterprise IM & GitHub Plugin Contract](/technical/contracts/im-and-github-plugins.md).

# Enterprise IM Plugin Guide (v0.1)

The retired v0.1 prototype defined `IMPlugin` in `internal/im/plugin.go` with four reference adapters (`feishu`, `dingtalk`, `wecom`, `slack`), registered in `NewRegistry()` and tested via `skybot im simulate <id> "<message>"`.

```go
type IMPlugin interface {
    ID() string
    Name() string
    BuildApprovalCard(task domain.Task) ApprovalCard
    ParseInbound(payload []byte) (InboundMessage, error)
}
```
