# Feature: Single-Custodian OS Keychain & Private `stdin` Secret Stream

## Expected Invariants
1. **Zero Plaintext in WebView / JS State**: `SecureStorageModule` has ONLY `hasKey`, `setSecret`, and `deleteSecret` (never `getSecret`). `StaveState.configuredSecrets` stores `Record<string, boolean>` only.
2. **Zero Network/Clef Secret RPCs**: Secrets never traverse `ClefOp`, HTTP, WebSocket, or UDS frames.
3. **OS-Private `stdin` Custody**:
   - Line 1 `stdinHandshake` injects initial Keychain secrets into `solird`'s RAM-only `RuntimeSecretStore` + `SecretScrubber`.
   - Subsequent updates arrive as live NDJSON lines (`{"op":"secrets.sync","set":{...},"delete":[...]}\n`).
   - Closing parent `stdin` immediately triggers `ExitWithParent`.
4. **Scrubber & Sandbox Injection**: Only environment credentials reach `ExecSpec.Env`. Scrub outbound Clef Protobuf payloads with `SecretScrubber.ScrubProto`. Dedicated `maas:decision-` keys must stay out of tool environments, relay lookups, ordinary CLI bindings, API key previews and remote bootstrap. Changing or removing a key invalidates outstanding decisions and one-time repair grants.

## How to Drive & Prove
1. Automated live binary probe (spawns real `bin/solird`, sends Line 1 + live `secrets.sync`, verifies `ExitWithParent` on EOF):
   ```bash
   bash .agents/skills/verify-solir/scripts/prove-solird-live.sh
   ```
2. Go + Rust + Stave contract tests:
   ```bash
   go test -v -run 'TestSolirdUnixSocketHandshakeAndExitWithParent' ./cmd/solird
   go test -v -run 'TestGatewayRejectsPrivilegedOpsOverWebSocketAndSyncsHostSecrets|TestSecretScrubber' ./internal/clef
   SOLIR_HOME="$(mktemp -d)" cargo test -p solir-desktop-shell windows_and_linux_shells_satisfy_native_spec_and_inv13
   ```

## Decision services

Use synthetic credentials with the real local daemon and a temporary socket.
The test substitutes a memory store for the OS vault. Check restart, scoped
rules, deletion and reconnection separately from external inference.

```sh
go build -o bin/solird ./cmd/solird
SOLIR_DECISION_E2E=1 pnpm exec vp test run packages/ui-react/src/__tests__/decisionDaemon.test.tsx
go test -count=1 ./internal/clef ./internal/clef/models ./internal/clef/credentials -run '^Test(Decision|Binding|SecretScrubber)'
```

### Optional live Jev comparison

Run only with permission to use the account and its inference credits. The
test uses a private pipe and an isolated project with fabricated tasks,
review comments and a local Git checkout. It calls the official TypeSafe
endpoint. No GitHub account or deployed repository is involved. On macOS
the following example assumes a dedicated Keychain item named
`solir-jev-live-test` already exists. Substitute the configured credential
reference if needed. Keep shell tracing off. Keep the secret out of command
arguments, environment variables, clipboard, files and test reports.

```sh
(
  set -eu
  dir="$(mktemp -d)"
  trap 'rm -f "$dir/clef.test" && rmdir "$dir"' EXIT
  go test -c -o "$dir/clef.test" ./internal/clef
  cd internal/clef
  security find-generic-password -s solir-jev-live-test -w |
    SOLIR_LIVE_JEV=stdin "$dir/clef.test" -test.run '^TestDecisionLiveJevShadow$' -test.v
)
```

Inspect the two follow-up comparisons and the new-task control. Record
abstentions separately from disagreements. For the PR, check the local edit
request, the conversational reply and the unsafe request. A repeated event
must be counted once. Assert that the worker run, grant and file are
unchanged. Revoke any temporary credential at the issuer after the test.
