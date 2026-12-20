# Knowledge Base Log

## 2026-12-20

- Initialized the OKF v0.2 `context-kg/` bundle as the single authoritative documentation store for Solir, replacing the ad-hoc `docs/` directory.
- Migrated active architecture, native parity, design system, and invariant standards into role-classified concepts under `business/`, `technical/`, and `quality/`.
- Added ADR `/technical/adr/route-a-tauri-desktop-unification.md`, interface contract `/technical/contracts/im-and-github-plugins.md`, domain model `/business/domain/execution-environments.md`, first-class `/quality/standards/test-case.md`, and 3 executable `Test Case` specs under `quality/test-cases/`.
- Isolated 5 superseded v0.1 SkyBot, Stage 1 five-client, and draft RFC pages into `/technical/archive/` with `status: deprecated`, `superseded_by`, and `lifecycle.archive` provenance.
- Enforced English-only Zero-CJK scanning across `context-kg/` via `scripts/check-i18n.mjs` Gate 4.
