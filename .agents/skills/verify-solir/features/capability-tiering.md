# Feature: Native Capability Tiering & 2-Tier `ClefOp` Trust Matrix

## Expected Invariants
1. **Zero Standalone Browser Web**: Production `@solir/canvas` (`apps/canvas/dist`) fails closed outside a native host and contains 0 bytes of `devNativeModules` / `MockLink`.
2. **Mobile (iOS / Android)** implements all 16 `NativeBaseModules` methods (`cache`, `storage`, `hostUI`, `link`, `secureStorage`, `trust`) with `desktop: {}` — **never** declaring desktop-only `file.pickDirectory` / `file.openInHost`.
3. **Desktop (macOS / Tauri)** implements all 18 methods (`NativeBaseModules` + `desktop.file`) with explicit dispatch branches (zero catch-all `_ => Ok(...)`).
4. **`solird` (`internal/clef/trust_policy.go`)** enforces `TrustPairedDevice` / `TrustLocalHostOnly` unconditionally in `Gateway.handleClientRPC` with **zero HTTP/WS ports and zero dev bypass flags**:
   - Unpaired or unknown transports fail closed on every `ClefOp` (`ERR_PAIRED_DEVICE_REQUIRED` / `ERR_NATIVE_HOST_REQUIRED`).
   - Paired remote mobile (`iroh-p2p` with `DevicePubKeyHex`) can invoke `TrustPairedDevice` ops, but calling `TrustLocalHostOnly` (`SANDBOX_*`, `TOOLS_*`) fails with `ERR_NATIVE_HOST_REQUIRED`.

## How to Drive & Prove
1. Static parity & anti-hollowing:
   ```bash
   node scripts/check-native-spec.mjs
   ```
2. Live Go 2-tier trust matrix & remote fail-closed check:
   ```bash
   go test -v -run 'TestEveryClefOpHasExplicitTrustTier|TestAuthorizeOpEnforcesTwoTierNativeMatrix|TestGatewayRejectsRemoteLocalHostOpsAndSyncsHostSecrets' ./internal/clef
   ```
3. Client-side Mobile graceful degradation (`desktop: {}`):
   ```bash
   pnpm test:stave
   ```
   Confirm `secrets.set` uses Keychain with zero plaintext in `StaveState`, while `sandbox.pickAndGrantPath` emits a clear Desktop-required toast without throwing.

## Local project coordination

`CLEF_OP_COORDINATION_SETTINGS`, `CLEF_OP_COORDINATION_RESOLVE` and
`CLEF_OP_SESSION_MERGE` require a local host. A paired device can read
project configuration through `CLEF_OP_PROJECT_CONFIG_GET`. It cannot
obtain a live merge receipt through that call. A local confirmation must
match both the observed verification run and the tested commit. The local
settings operation also carries mode changes. Check that the main composer
uses Automatic by default, that Manual blocks new automatic submissions and
that the five limits stay inside Advanced settings.

```sh
go test -count=1 ./internal/clef -run '^Test(CoordinationSettingsLocalBoundaryAndDurability|CoordinationModeAdmission|CoordinationModeInheritanceAndRestart|CoordinationModeWriteConflicts|CoordinationRecoveryRequiresExplicitStopForUnknownExecution|OnlyLocalCoordinatorCanMergeTestedCommitOnce|CoordinationTwoTasksRepairRestartAndConfirm)$'
```

See [project coordination](../../../../docs/projects-coordination.md) for
settings inheritance, inspection and recovery behavior.
