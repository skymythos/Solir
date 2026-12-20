---
type: Architecture
title: SkyBot v0.1 Single-Binary Architecture (Superseded)
description: Historical record of the retired v0.1 single-binary SkyBot prototype (cmd/skybot, internal/domain, internal/im, internal/tui, internal/web).
tags: [skybot, v0-1, prototype, superseded]
status: deprecated
deprecated_reason: Retired during Route A consolidation in favor of the Solir Stave x Clef control plane (solird and slr).
superseded_by: /technical/architecture/solir-stave.md
lifecycle:
  archive:
    effective_period: "2026-12-07 to 2026-12-20"
    reason: Single-binary HTTP/TUI prototype replaced by zero-port Clef UDS daemon (solird --resident) and slr CLI.
    replacement: /technical/architecture/solir-stave.md
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: solird-main
    resource: ../../../cmd/solird/main.go
    title: Active solird Daemon Entry Point
---

> **Effective Period**: 2026-12-07 to 2026-12-20 (`status: deprecated`). Replaced by [Solir Architecture Blueprint](/technical/architecture/solir-stave.md) and [Clef Wire Protocol](/technical/architecture/solir-clef.md).

# SkyBot Architecture (v0.1 Prototype)

## Design Principles

1. **Single-Binary Local First**: One Go binary served the CLI, terminal TUI, embedded local Web Workbench, and IM webhook/simulation endpoints.
2. **Zero External Go Dependencies**: Core orchestration, persistence, HTTP API, TUI, and OpenAI-compatible HTTP client used Go standard library only.
3. **Human-in-the-Loop Approval & Explicit Knowledge Distillation**: High-risk operations paused in `waiting_approval` and emitted IM approval cards; lessons became `SkillCandidate`s before confirmation.
4. **Portable Asset Contract (`skybot.bundle/v1`)**: Employees and confirmed skills exported as JSON bundles for sharing or enterprise import.

## Retired Package Map

- `cmd/skybot`: CLI routing `tui`, `serve`, `run`, `employee`, `im`, `model`, and `version`.
- `internal/domain`: Structs (`Employee`, `Skill`, `Task`, `Approval`, `ModelProfile`, `IMAdapterConfig`, `PortableBundle`).
- `internal/store`: Atomic JSON persistence under `SKYBOT_HOME` (`~/.skybot`).
- `internal/runtime`: `local-demo` and `openai-compatible` drivers.
- `internal/im`: Open `IMPlugin` interface (`feishu`, `dingtalk`, `wecom`, `slack`).
- `internal/supervisor`, `internal/tui`, `internal/web`: Original single-binary engine, ANSI TUI, and REST workbench under `/api/v1/*`.
