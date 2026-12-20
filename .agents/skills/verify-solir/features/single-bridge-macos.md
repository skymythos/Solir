# Tauri desktop transport and window isolation

## Expected invariants

1. Only a local canvas whose label matches its Tauri window may call application commands. Guest browsers have no IPC capabilities or access to the Solir custom scheme.
2. Desktop methods dispatch to real device services. Rust checks pending approvals against their native challenge before signing.
3. The application and its private daemon communicate over a mode 0600 Unix socket. The sandbox network proxy may listen on an ephemeral loopback port.

## How to verify

1. Run `node scripts/check-native-spec.mjs` and `make test-rust`.
2. Run `make build-macos` and `bash .agents/skills/verify-solir/scripts/doctor.sh` to check the signed bundle.
3. Drive the packaged application on a virtual display. Open a local page, select an element, and verify that the screenshot, selector and annotation appear together. Switch workbench tabs, detach and restore a browser, and check that unsaved changes require an inline decision before quitting. Save screenshot evidence under `.solir-verify-evidence/<run-id>/`.
4. Inspect both process IDs with `lsof -nP -iTCP -sTCP:LISTEN`. Verify there is no TCP control-plane listener. Run the live daemon probe and verify parent exit cleanup.
