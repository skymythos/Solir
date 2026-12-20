---
type: Test Case
title: "TC-CLEF-001: Clef 2-Tier Trust Matrix & Private stdin Secrets"
description: Verifies exhaustive ClefOp trust classification, RAM-only stdin secret sync with scrubbing, zero control-plane TCP ports, and ExitWithParent cleanup.
tags: [test-case, tc-clef-001, clef, trust, secrets, uds, inv-09]
status: stable
generated: { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
verified:
  - { by: "agent:antigravity", at: "2026-12-20T14:20:00+08:00" }
sources:
  - id: trust-policy-test
    resource: ../../../internal/clef/trust_policy_test.go
    title: Clef 2-Tier Trust Policy Tests
  - id: handshake-test
    resource: ../../../cmd/solird/handshake_test.go
    title: solird Handshake, Resident, and ExitWithParent Tests
---

# TC-CLEF-001: Clef 2-Tier Trust Matrix & Private `stdin` Secrets

- **Goal / Requirement**: Enforce [Clef Wire Protocol & Sandbox](/technical/architecture/solir-clef.md) and `INV-09` / `INV-12` in [Code Design Standard](/technical/standards/code-design.md).
- **Scope**: `solird`, `internal/clef`, `internal/auth`, `cmd/solird`.
- **Preconditions**: Isolated temp `SOLIR_HOME` and built `bin/solird`.

## Steps & Expected Results

1. **Exhaustive Trust Classification**: Enumerate every `ClefOp` in `clefpb.ClefOp_name`; verify each maps to an explicit tier (`TrustPairedDevice` or `TrustLocalHostOnly`).
2. **Remote Fail-Closed**: Invoke `TrustLocalHostOnly` ops over `iroh-p2p` (`DevicePubKeyHex` set) and unknown transports; assert `STATUS_CODE_PERMISSION_DENIED` / `ERR_NATIVE_HOST_REQUIRED` (and `ERR_PAIRED_DEVICE_REQUIRED` for unpaired peers).
3. **Private `stdin` Secret Stream & Scrubber**: Send initial secret in Line 1 handshake and live NDJSON `secrets.sync` update/delete over `stdin`; verify RAM-only storage, `SecretScrubber` masking, and removal on delete.
4. **Sidecar vs Resident Lifecycle**: Verify sidecar mode removes socket and exits on `stdin` EOF (`ExitWithParent`), while `--resident` survives `stdin` EOF until explicit shutdown op.

## Boundary Variants

- Unknown op (`CLEF_OP_UNSPECIFIED`) returns `STATUS_CODE_UNIMPLEMENTED` / `UNSUPPORTED_OP`.
- Zero non-loopback / control-plane TCP listeners on the `solird` PID (at most 1 loopback-only ephemeral sandbox `NetworkProxy` listener).
- Socket mode strictly `0600`.

## Automation Mapping & Status

- **Status**: `verified` (verified in session `make check-gate` run and `doctor.sh`).
- **Tests**:
  - `internal/clef/trust_policy_test.go` (`TestEveryClefOpHasExplicitTrustTier`, `TestAuthorizeOpEnforcesTwoTierNativeMatrix`, `TestGatewayRejectsRemoteLocalHostOpsAndSyncsHostSecrets`)
  - `cmd/solird/handshake_test.go` (`TestSolirdUnixSocketHandshakeAndExitWithParent`, `TestSolirdResidentModeSurvivesStdinEOFAndHonorsShutdownOp`)
  - Live probe: `.agents/skills/verify-solir/scripts/prove-solird-live.sh`
