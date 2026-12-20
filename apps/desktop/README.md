# Solir desktop

Tauri hosts the React canvas and starts one private `solird` process. The desktop UI uses Stave for conversations, workbench state and project operations. The same daemon owns projects, worktrees, sessions and execution across runtimes. Terminal bytes use the Clef connection.

## Launch on macOS

Run `pnpm install --frozen-lockfile`, then `make build-macos` and `open dist/Solir.app`. Use `SOLIR_BUILD_PROFILE=debug make build-macos` for a local development build. `SOLIR_WINDOW_BOUNDS=x,y,width,height` places the window on an attached display in logical points. Omit it to restore the last saved bounds.

## Storage and isolation

Use the same `SOLIR_HOME` (default `~/.solir`) to reopen existing projects and threads. Close any other instance using that directory first. Host preferences and login stores are separate across platforms. The application leaves the previous encrypted vault intact. Reconnect missing providers in Settings. The host never reads another browser's keychain.

Use an empty `SOLIR_HOME` and `SOLIR_KEYCHAIN_MODE=memory` for local smoke tests. These settings isolate daemon state and secret writes. On macOS, the canvas and persistent browser use separate WebKit data stores scoped to that home. Cold starts restore durable panels and discard process-local browser and terminal IDs. Use temporary preview mode for disposable sites.

The current desktop transport requires Unix domain sockets. Screen and accessibility capture, element picking, live speech and glass use macOS helpers. The release workflow targets macOS. See [native boundaries](../../docs/native-components.md) for the IPC contract.
