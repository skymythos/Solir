---
type: Test Case
title: "TC-EXEC-002: Execution Environments, Wave 2 Closure & SSH Proxy"
description: Verifies Local Sandbox, preserved Cloud Connector, Direct Remote SSH Clef UDS proxying, and Mobile IrohClefBridge PQC framing.
tags: [test-case, tc-exec-002, connector, ssh, iroh, permission-mode, guardian]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: ssh-proxy-test
    resource: ../../../internal/clef/ssh_proxy_test.go
    title: Remote SSH Clef UDS Proxy Tests
  - id: wave2-test
    resource: ../../../internal/clef/wave2_closure_test.go
    title: Wave 2 Functional Closure Tests
---

# TC-EXEC-002: Execution Environments, Wave 2 Closure & SSH Proxy

- **Goal / Requirement**: Validate [Execution Environments](/business/domain/execution-environments.md) and [Route A ADR](/technical/adr/route-a-tauri-desktop-unification.md).
- **Scope**: `internal/clef`, `internal/connector`, `internal/remote`, `crates/native-modules`.
- **Preconditions**: Isolated short temp socket directory on macOS (`/tmp/s-ssh-*` to stay under the 104-byte UDS limit).

## Steps & Expected Results

1. **Permission Mode & Guardian**: Verify `PermissionMode` drives escalation without prompt keyword matching, and Guardian enforces allow/deny/redline escalation.
2. **IM Approval Waiter & Compaction**: Verify non-redline IM callbacks wake waiting approval channels bound to default local `ProjectId`, and `/compact` summary checkpoints slice prior history cleanly.
3. **Explicit `@Skill` & MCP Mounts**: Verify `ResolveExplicitSkills` and `ResolveExplicitMCPServers` reject protected paths.
4. **Remote SSH Clef UDS Proxy**: Route workspace/git/session/PTY ops to `EXECUTION_ENVIRONMENT_SSH` through `EnsureConnectedSocket`; verify clean forwarding without lock-order deadlocks.
5. **Cloud Connector Coexistence & Mobile P2P**: Verify `CLEF_OP_CONNECTOR_*` remains active (`TrustLocalHostOnly` for custody mutations) alongside `IrohClefBridge` (`solir/clef/v1` ALPN).

## Boundary Variants

- Unauthenticated/remote `iroh-p2p` peers blocked from `CLEF_OP_CONNECTOR_PAIR_EXCHANGE`, `CLEF_OP_CONNECTOR_UNPAIR`, `CLEF_OP_CONNECTOR_DIRECTORIES_SAVE`, and `CLEF_OP_REMOTE_SSH_*`.
- Symlink traversal and protected paths rejected during skill/MCP mount resolution.

## Automation Mapping & Status

- **Status**: `verified` (verified in session `make check-gate` run: Go `-race` + Cargo workspace tests).
- **Tests**:
  - `internal/clef/wave2_closure_test.go` (`TestWave2*`)
  - `internal/clef/ssh_proxy_test.go`
  - `internal/clef/remote_test.go`
  - `crates/native-modules/src/iroh_bridge.rs`
