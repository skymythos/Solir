---
type: Knowledge Schema
title: Solir Knowledge Base Schema
description: Defines the OKF v0.2 taxonomy, naming rules, navigation budgets, Zero-CJK policy, and archive lifecycle contract for context-kg.
tags: [meta, schema, okf, governance]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: agents-contract
    resource: ../../AGENTS.md
    title: Solir Agent Engineering & Verification Contract
---

# Solir Knowledge Base Schema (OKF v0.2)

This repository maintains all durable engineering, domain, quality, and historical documentation inside `context-kg/` following the Open Knowledge Format (OKF) v0.2 specification.

## Top-Level Branches & Navigation Budgets

| Branch | Role Subdirectories | `max_direct_concepts` | Purpose |
| --- | --- | :---: | --- |
| `_meta/` | (root) | 8 | Bundle schema and governance contracts |
| `business/` | `domain/` | 16 | Domain models, execution environment boundaries, and design specifications |
| `technical/` | `architecture/`, `adr/`, `contracts/`, `standards/`, `archive/` | 16 | Active architecture, decision records, wire/plugin contracts, code design standards, and deprecated history |
| `quality/` | `standards/`, `test-cases/` | 16 | Test case coding standard and scenario-level verification specifications |
| `tasks/` | `session-summaries/YYYY/MM/` | 16 | Actionable lessons learned and point-in-time session continuity snapshots |

## Mandatory Rules

1. **English-Only / Zero CJK (`AGENTS.md`)**: Every file inside `context-kg/` (including `index.md`, `log.md`, `archive/`, `lessons.md`, and `session-summaries/`) must contain zero Chinese/CJK characters. Enforced automatically by `scripts/check-i18n.mjs` Gate 4.
2. **Strict Kebab-Case Concept IDs**: Concept filenames match `^[a-z0-9]+(?:-[a-z0-9]+)*\.md$` (no dots or uppercase letters; use `v0-1`, not `v0.1`). Avoid revision status words (`final`, `latest`, `current`, `draft`, `deprecated`, `old`, `legacy`, `historical`, `archived`) in filenames.
3. **Reserved Files**: `index.md` and `log.md` are reserved. Only bundle root `context-kg/index.md` carries YAML frontmatter (`okf_version: "0.2"`). Every non-root `index.md` lists all direct concepts and subdirectories with ` - <one-sentence description>`. Every `log.md` uses `## YYYY-MM-DD` sections sorted newest-first without frontmatter.
4. **Provenance & Lifecycle Reconciliation**: Every concept declares `type`, `title`, `description`, `tags`, `status` (`draft | stable | deprecated`), `generated`, `verified`, and `sources` (relative paths resolved from the concept's own parent directory). One current conclusion exists per scope and time window.
5. **Historical Isolation**: Superseded documents with audit, migration, or rationale value move to `technical/archive/` with `status: deprecated`, `deprecated_reason`, `superseded_by`, and `lifecycle.archive` (`effective_period`, `reason`, `replacement`). Active indexes navigate history only through the `archive/` directory entry.
6. **Progressive Links**: Use bundle-root links (`/technical/architecture/solir-stave.md`) between concepts inside `context-kg/`, and accurate relative paths (or inline code spans) for repository files outside `context-kg/`.
