# Contributing to Solir

Thank you for your interest in contributing to **Solir**!

Before submitting changes, review [AGENTS.md](AGENTS.md), [context-kg/index.md](context-kg/index.md), [solir-stave.md](context-kg/technical/architecture/solir-stave.md), [solir-clef.md](context-kg/technical/architecture/solir-clef.md), and [code-design.md](context-kg/technical/standards/code-design.md).

## Development Setup & Verification

```bash
make fix           # Auto-fix formatting and mechanical drift
make check-fast    # Fast inner loop (vet, AST guards, lint/types, synctest)
make check-gate    # Full Go, TypeScript/Stave, Rust, and Swift gate
make check-formal  # Fail-closed TLC (TLA+) and Lean 4 formal checks
```

## High-Impact Contribution Areas

1. **Control Plane, Trust & Dual-Boundary Sandbox (`internal/{clef,sandbox,auth}`)**:
   - Extend Clef Protobuf RPCs (`proto/solir/clef/v1/`), keep `internal/clef/trust_policy.go` exhaustive, and enforce OS-native sandbox isolation (`Seatbelt`, `bubblewrap`, `NetworkProxy`).
2. **Plugins & Cross-Product Integrations (`internal/plugins/{feishulark,slack,github}`, `internal/connector`, `internal/remote`)**:
   - Keep outbound IM cards single-source via `packages/i18n/locales/*/im.json` (`embed.go`), preserve `INV-09` redline approval enforcement, and keep Cloud Connector and Remote SSH cleanly separated.
3. **Client Kernel & Shared UI (`packages/{stave,ui-react,native-spec,i18n}`)**:
   - Follow `INV-01`–`INV-10`, atomic block subscriptions, zero ternaries, and zero hardcoded UI copy.
4. **Unified Desktop & Mobile Shells (`apps/{desktop,ios,android}`, `crates/`)**:
   - Build macOS desktop via `make build-macos`, run Tauri 2 dev via `make run-tauri`, and keep mobile shells strictly on the 16 universal `NativeBaseModules` with single-channel `solirBridge` on iOS.

## Pull Request Checklist

- Use English Conventional Commits (`feat(scope): ...`, `fix(scope): ...`).
- Keep zero CJK characters outside `packages/i18n/locales/zh-CN/*.json` and generated tables.
- Keep zero prose comments in hand-written code and zero lint/type escape hatches.
- Run `make check-gate` (and `make check-formal` when modifying control plane, trust, sandbox, PTY, or i18n).
- All contributions are licensed under the Apache License 2.0.
