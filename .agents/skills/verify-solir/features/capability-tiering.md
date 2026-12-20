# Feature: Native Capability Tiering & 2-Tier `ClefOp` Trust Matrix

## Expected Invariants
1. **Zero Standalone Browser Web**: Production `@solir/canvas` (`apps/canvas/dist`) fails closed outside a native host and contains 0 bytes of `devNativeModules` / `MockLink`.
2. **Mobile (iOS / Android)** implements all 16 `NativeBaseModules` methods (`cache`, `storage`, `hostUI`, `link`, `secureStorage`, `trust`) with `desktop: {}` — **never** declaring desktop-only `file.pickDirectory` / `file.openInHost`.
3. **Desktop (`apps/desktop`, unified Rust Tauri 2 across macOS, Windows, and Linux)** implements all 21 methods (16 `NativeBaseModules` + 5 desktop-only `file.*` and `computerUse.*`) with explicit dispatch branches (zero catch-all `_ => Ok(...)`).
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
   go test -race -v -run 'TestEveryClefOpHasExplicitTrustTier|TestAuthorizeOpEnforcesTwoTierNativeMatrix|TestGatewayRejectsRemoteLocalHostOpsAndSyncsHostSecrets' ./internal/clef
   ```
3. Client-side Mobile graceful degradation (`desktop: {}`):
   ```bash
   pnpm test:stave
   ```
   Confirm `secrets.set` uses Keychain with zero plaintext in `StaveState`, while `sandbox.pickAndGrantPath` emits a clear Desktop-required toast without throwing.
