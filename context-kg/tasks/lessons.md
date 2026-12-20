---
type: Lessons Learned
title: Repository Knowledge & Engineering Lessons
description: Actionable rules for maintaining Solir's OKF v0.2 context-kg knowledge bundle, Zero-CJK hygiene, and desktop architecture invariants.
tags: [tasks, lessons, okf, knowledge-governance, zero-cjk]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: agents-md
    resource: ../../AGENTS.md
    title: Solir Agent Engineering & Verification Contract
---

# Repository Knowledge & Engineering Lessons

1. **Use `context-kg/` (OKF v0.2) via `knowledge-maintainer` instead of ad-hoc `docs/` folders**:
   - Store architecture blueprints, ADRs, interface contracts, code design standards, test case standards, test cases, and archived historical docs inside `context-kg/` using strict kebab-case filenames, YAML frontmatter, provenance `sources`, and hierarchical `index.md` files.
   - Always reconcile superseded documents into `technical/archive/` with `status: deprecated`, `superseded_by`, and `lifecycle.archive` rather than leaving stale drafts in active folders.
2. **Enforce Zero-CJK Repository-Wide in Gate 4**:
   - Do not write Chinese/CJK text in docs, RFCs, runtime prompts, skills, or `context-kg/`. Keep Chinese exclusively inside `packages/i18n/locales/zh-CN/*.json` and generated lookup tables, verified by `scripts/check-i18n.mjs` Gate 4.
3. **Preserve Append-Only i18n Schema Locks When Retiring Shells**:
   - When deleting a legacy client shell (such as `apps/macos`), tombstone its previously locked `native.json` keys in `RETIRED_LOCKED_NATIVE_KEYS` inside `scripts/check-i18n.mjs` instead of shifting or deleting indices.
4. **Never Re-Introduce Unproxied HTTP Ports or Electron Dependencies**:
   - Desktop runs solely on unified Rust Tauri `2.13` (`apps/desktop`) with `Window::add_child` embedded webviews; CLI (`slr`) and desktop communicate with `solird` exclusively over `0600` UDS Clef Protobuf frames.
5. **Keep Cloud Connector Distinct from Remote SSH and Mobile P2P**:
   - `internal/connector` (`EXECUTION_ENVIRONMENT_REMOTE`) serves cross-product workspace integration and must not be conflated with `EXECUTION_ENVIRONMENT_SSH` or `IrohClefBridge`.
