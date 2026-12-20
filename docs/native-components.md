# Native components and the shared canvas

[Solir architecture](architecture.md) · [Client invariants](standards/stave-invariants.md)

## Host capabilities

`packages/native-spec/src/index.ts` defines the base device methods for cache, preferences, host UI, binary link, secure storage and trust. Desktop adds directory selection, opening files and computer use. The optional desktop capabilities in `packages/native-spec/src/desktop.ts` include native menus, dictation, browser operations and PTY transport.

The canvas injects available capabilities into each Stave instance. Check capability presence before displaying a control. Native methods expose device behavior. Domain operations use the Clef client.

## Desktop rendering

Tauri mounts the embedded canvas from `apps/canvas/dist`. The only desktop adapter is `apps/canvas/src/bootstrap/tauriNativeModules.ts`. The host accepts custom commands only from the local canvas with a matching window label. Each canvas connects to its own daemon stream. Reverse requests reach the main canvas, which displays the pending decision. Rust checks the challenge and sends the signed response to the original connection.

A browser tab uses a separate child webview with no application capability. Its viewport follows the active panel. The host can move the live view between windows. On macOS an isolated WKContentWorld supports element selection and WKWebView provides snapshots. Browser data import requires an explicit JSON selection.

The shared canvas owns panel layout, tab selection and tool rendering. Split and full layouts use `WorkbenchPanel`. Both docked and detached tabs render `WorkbenchTabBody`. The daemon owns terminal processes. The web terminal renders their output and sends input through the host transport.

## Verification

`node scripts/check-native-spec.mjs` checks platform implementations and usage. `make test-swift` checks the native macOS helpers. `pnpm check:stave` includes the Tauri adapter and React tests plus the production build.

Use `./scripts/generate-uniffi-bindings.sh` to build the shared Rust libraries and generate mobile Swift and Kotlin bindings with `uniffi-bindgen`.
