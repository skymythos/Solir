# Feature: Single-Custodian OS Keychain & Private `stdin` Secret Stream

## Expected Invariants
1. **Zero Plaintext in WebView / JS State**: `SecureStorageModule` has ONLY `hasKey`, `setSecret`, and `deleteSecret` (never `getSecret`). `StaveState.configuredSecrets` stores `Record<string, boolean>` only.
2. **Zero Network/Clef Secret RPCs**: Secrets never traverse `ClefOp`, HTTP, WebSocket, or UDS frames.
3. **OS-Private `stdin` Custody**:
   - Line 1 `stdinHandshake` injects initial Keychain secrets into `solird`'s RAM-only `RuntimeSecretStore` + `SecretScrubber`.
   - Subsequent updates arrive as live NDJSON lines (`{"op":"secrets.sync","set":{...},"delete":[...]}\n`).
   - Closing parent `stdin` immediately triggers `ExitWithParent`.
4. **Scrubber & Sandbox Injection**: Active secrets are injected into sandboxed tool `ExecSpec.Env` and scrubbed from any outbound Clef Protobuf payload via `SecretScrubber.ScrubProto`.

## How to Drive & Prove
1. Automated live binary probe (spawns real `bin/solird`, sends Line 1 + live `secrets.sync`, verifies `ExitWithParent` on EOF):
   ```bash
   bash .agents/skills/verify-solir/scripts/prove-solird-live.sh
   ```
2. Go + Rust + Stave contract tests:
   ```bash
   go test -race -v -run 'TestSolirdUnixSocketHandshakeAndExitWithParent' ./cmd/solird
   go test -race -v -run 'TestGatewayRejectsPrivilegedOpsOverWebSocketAndSyncsHostSecrets|TestSecretScrubber' ./internal/clef
   SOLIR_HOME="$(mktemp -d)" cargo test -p solir-desktop-shell windows_and_linux_shells_satisfy_native_spec_and_inv13
   ```
