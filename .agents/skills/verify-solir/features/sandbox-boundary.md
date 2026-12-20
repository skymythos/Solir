# Feature: Dual-Boundary Sandbox & Opt-In Discovery

## Expected Invariants
1. **Zero Silent Scanning**: `DiscoveryAccess` defaults to `{ allowPathScan: false, allowAuthCheck: false }`; `internal/tools/scanner.go` scans nothing until explicitly enabled.
2. **Immutable Protected Paths**: `~/.ssh`, `~/.aws`, `~/.kube`, `~/.gnupg`, `~/Desktop`, `~/Documents`, `~/Downloads`, `.env`, and key files cannot be granted even via symlinks or raw control-character injection (`\x00`, `\r`, `\n`).
3. **OS Sandbox Enforcement (macOS Seatbelt / Linux `bwrap`)**: Sandboxed processes receive `EPERM` on protected paths and read-only grants while writing cleanly inside granted workspace paths and `<SandboxRoot>`.
4. **Live Egress Elevation (`NetworkProxy`)**: Unknown outbound domains pause cleanly for live `APPROVAL_REQUEST` elevation (`ONCE` / `PROJECT` / `DENY`).

## How to Drive & Prove
```bash
go test -v ./internal/sandbox ./internal/tools
```
Check evidence in `.solir-verify-evidence/<run-id>/trust-and-sandbox.log` for real `sandbox-exec` Seatbelt `EPERM` pass lines and symlink-escape rejection.
