# Stave invariants

Read the [architecture](../architecture.md) for state ownership and the [verification guide](../../CONTRIBUTING.md) for commands.

| ID | Contract | Where to check |
| --- | --- | --- |
| INV-01 | The UI depends on Stave and typed capabilities. Stave has no React or host imports. | `.dependency-cruiser.cjs`, `.oxlintrc.json` |
| INV-02 | Each window creates its own object graph and vanilla Zustand store. Session views partition drafts and panels by location. | `packages/stave/src/di/objectGraph.ts`, `state/sessionView.ts` and object graph isolation tests |
| INV-03 | The host implements device primitives. Session, project and runtime calls travel through Clef. | `packages/native-spec` and `scripts/check-native-spec.mjs` |
| INV-04 | Native and React actions are serializable intents. Parse them at entry and dispatch through the typed registry. | `packages/stave/src/intents` |
| INV-05 | Apply events in epoch and sequence order. Match user messages with idempotency keys. Keep receipts scoped to the intended request. | `internal/sessionlog`, `internal/clef`, `packages/stave/src/userBlockReconcile.test.ts` |
| INV-06 | Product React components subscribe to state. Ref callbacks manage DOM attachment and cleanup. | `.oxlintrc.json`, `scripts/oxlint-stave-plugin.mjs` |
| INV-07 | A streaming block update should leave historical rows untouched. | `packages/ui-react/src/__tests__/stave.profiler.test.tsx` |
| INV-08 | Offload large log payloads to attachment handles and bound inline state. | `internal/sessionlog/log.go` and Stave state safety tests |
| INV-09 | Sensitive approvals require the trusted authorization path and a verified daemon response. | `internal/auth`, `internal/clef`, `formal/clef/ClefSync.tla` |
| INV-10 | Advertise host capabilities truthfully. Production requires a supported host. | `scripts/check-native-spec.mjs` and the production bundle checks |
| INV-11 | Verify signed update metadata and payloads before staging. | `crates/pqc-updater` and updater tests in `internal/clef` |
| INV-12 | Execute tools through the sandbox, respect protected paths and gate host discovery on consent. | `internal/sandbox`, `internal/tools`, `scripts/solir-go-guard.go` |
| INV-13 | Local use works without a hosted relay. | `crates/native-modules` and the [relay guide](../../deploy/byo-relay/README.md) |

The checked-in guard and lint configurations define the current thresholds. Use `make check-fast` for local feedback and `make check-gate` for the integrated checks.
