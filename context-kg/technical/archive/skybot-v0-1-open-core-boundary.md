---
type: Domain Model
title: SkyBot v0.1 Open-Core Boundary (Superseded)
description: Historical positioning note comparing local v0.1 SkyBot (~/.skybot, skybot.bundle/v1) with commercial SkyMythos Enterprise.
tags: [skybot, v0-1, open-core, positioning, superseded]
status: deprecated
deprecated_reason: Superseded by Solir execution environment model and preserved Cloud Connector integration.
superseded_by: /business/domain/execution-environments.md
lifecycle:
  archive:
    effective_period: "2026-12-07 to 2026-12-20"
    reason: Early v0.1 positioning note; active cross-product integration lives in internal/connector (EXECUTION_ENVIRONMENT_REMOTE).
    replacement: /business/domain/execution-environments.md
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: connector-proto
    resource: ../../../proto/solir/clef/v1/connector.proto
    title: Active Clef Connector Contract
---

> **Effective Period**: 2026-12-07 to 2026-12-20 (`status: deprecated`). Replaced by [Execution Environments](/business/domain/execution-environments.md) and [BYO-Relay](../../../deploy/byo-relay/README.md).

# Open-Core Boundary: SkyBot (OSS) vs SkyMythos Enterprise

| Layer | SkyBot Local (Apache-2.0) | SkyMythos Enterprise (Commercial) |
| --- | --- | --- |
| **Target User** | Individual developers & small tech teams | 50–5000+ engineering & business organizations |
| **Execution Boundary** | Local workstation process (`~/.skybot`) | Multi-cluster isolated cloud sandboxes (K8s / microVM / E2B) |
| **Credential Security** | User-managed local env vars / local config | Zero-trust center proxy; upstream keys never enter sandboxes |
| **Availability & Recovery** | Runs while user workstation is active | 7x24 unattended durable execution |
| **Identity & Compliance** | Single local user | Enterprise OIDC/SSO, RBAC, offboarding tombstones, audit log |
| **Knowledge Scope** | Personal employee skills & local task logs | Permission-isolated Repository & Project Knowledge |
| **Cost & Observability** | Basic local model profile management | Department budgets, ROI dashboards, OpenTelemetry traces |

Employees and confirmed skills were originally exported via `skybot employee export <employee-id>` (`schema: "skybot.bundle/v1"`).
