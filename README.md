# Solir

Solir is a local-first workspace for running coding agents. Start a conversation with a runtime such as Claude Code or Codex, or select an agent profile. Keep the conversation open while reviewing changes, browsing files or running a terminal.

[Architecture](docs/architecture.md) · [Client invariants](docs/standards/stave-invariants.md) · [Native components](docs/native-components.md) · [Localization](docs/i18n-architecture.md) · [Design system](docs/design-system.md) · [IM channels](docs/im-plugin-guide.md) · [Relay](deploy/byo-relay/README.md) · [Open core](docs/open-core-boundary.md)

## Run the daemon and CLI

Use Go 1.27.5 and a Unix domain socket. From the repository root, start the standalone daemon in one terminal.

```sh
make run-solird
```

In another terminal, use the same `SOLIR_HOME`. The default is `~/.solir`.

```sh
./bin/slr sessions
./bin/slr agent list
./bin/slr model list
./bin/slr im list
./bin/slr help
```

With a configured runtime, `./bin/slr run -tool codex "Review the project"` creates a session and submits a prompt. The receipt contains the session ID and run ID. Use `./bin/slr read <session-id>` to read recent blocks and `./bin/slr run -session <session-id> "Continue"` to follow up. `make run-tui` opens the same client interactively.

The CLI connects to `$SOLIR_HOME/run/solird.sock`. Desktop hosts launch their own sidecar with a private socket. Stop the standalone daemon before starting a desktop host with the same home, or use separate homes for separate instances.

## Run the desktop client

Use Node.js 26.15.1 LTS, pnpm 9, Rust, Go 1.27.5 and the platform build tools. Build the macOS client with Xcode and the macOS 26 SDK or later.

```sh
pnpm install --frozen-lockfile
make build-macos
open dist/Solir.app
```

`make run-tauri` launches the Rust host with the embedded canvas. `make package-dmg` packages the signed application. `make build-updater` builds the standalone update verifier. See [desktop setup](apps/desktop/README.md) for storage and platform details.

Use `pnpm dev` to work on the local UI. `pnpm build` also produces a standalone preview at `dist/preview/index.html`. The preview uses an in-memory development link. The production canvas requires a native host.

## Verify changes

See the [product workflow](docs/workflow.md), [contributor checks](CONTRIBUTING.md) and [repository rules](AGENTS.md).

## License

Licensed under the [Apache License 2.0](LICENSE).
