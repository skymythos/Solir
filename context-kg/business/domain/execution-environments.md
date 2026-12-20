---
type: Domain Model
title: Solir Execution Environments & Collaboration Surfaces
description: Defines the four non-conflicting execution surfaces supported by Solir (Local, Cloud Connector, Remote SSH, and Mobile Iroh P2P).
tags: [domain, execution-environment, connector, ssh, iroh, p2p]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: connector-proto
    resource: ../../../proto/solir/clef/v1/connector.proto
    title: Clef Connector Protobuf Contract
  - id: sessions-proto
    resource: ../../../proto/solir/clef/v1/sessions.proto
    title: Clef Sessions Protobuf Contract
  - id: byo-relay
    resource: ../../../deploy/byo-relay/README.md
    title: Self-Hosted Iroh BYO-Relay Deployment
---

# Solir Execution Environments & Collaboration Surfaces

Solir models local execution, cross-product cloud integration, direct SSH hosts, and mobile peer-to-peer control as four independent, non-conflicting surfaces unified under one Clef `Session` model.

## Four Coexisting Surfaces

| Surface | Protocol / Enum | Owner Package | Purpose |
| --- | --- | --- | --- |
| **Local OS Sandbox** | `EXECUTION_ENVIRONMENT_LOCAL` | `internal/sandbox`, `internal/clef` | Default workstation execution inside Seatbelt / `bubblewrap` / Restricted Token isolation with `ProtectedPaths` and `NetworkProxy`. |
| **Cloud Connector** | `EXECUTION_ENVIRONMENT_REMOTE` (`CLEF_OP_CONNECTOR_*`) | `internal/connector` | Preserved cross-product integration allowing Solir to pair and link directories with an external companion product workspace. Independent of Remote SSH and mobile P2P. |
| **Direct Remote SSH** | `EXECUTION_ENVIRONMENT_SSH` (`ssh_host_id`) | `internal/remote`, `internal/clef/ssh_proxy.go` | Proxies Clef UDS operations, workspaces, Git, sessions, and PTY streams through `sshManager`'s forwarded `localTunnelSocket` to a remote `solird`. |
| **Mobile Iroh P2P** | `iroh` 1.x QUIC (`solir/clef/v1` ALPN) | `crates/native-modules/src/iroh_bridge.rs`, `apps/ios`, `apps/android` | Zero-cloud LAN mDNS and hybrid PQC (`X25519 + ML-KEM-1024 + AES-256-GCM`) peer link; optionally routed through self-hosted [BYO-Relay](../../../deploy/byo-relay/README.md). |

## Trust Separation

- Remote paired devices (`iroh-p2p`) are restricted to `TrustPairedDevice` ops and cannot invoke `TrustLocalHostOnly` mutations (such as `CLEF_OP_CONNECTOR_PAIR_EXCHANGE`, `CLEF_OP_REMOTE_SSH_*`, `CLEF_OP_SANDBOX_GRANT_PATH`, or `PTY_PROFILE_HOST_SHELL`).
- Cloud Connector pairing and directory authorization are explicitly preserved as first-class cross-product capabilities alongside Direct SSH hosts in the Work Location picker (`packages/ui-react/src/components/WorkLocationPopover.tsx`).

## Related Concepts

- [Solir Architecture Blueprint](/technical/architecture/solir-stave.md)
- [Clef Wire Protocol & Sandbox](/technical/architecture/solir-clef.md)
- [Execution Environments & SSH Proxy Test Case](/quality/test-cases/tc-execution-environments-and-ssh-proxy.md)
- [Archived SkyBot v0.1 Open-Core Note](/technical/archive/skybot-v0-1-open-core-boundary.md)
