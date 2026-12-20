# Solir localization

The catalogs in `packages/i18n/locales` supply the shared UI, native shells, structured errors and IM cards. Each namespace has matching `en-US` and `zh-CN` files.

| Namespace | Consumer |
| --- | --- |
| `web` | React canvas and Stave UI strings |
| `native` | Indexed strings for native surfaces |
| `codes` | Structured error localization |
| `im` | Provider messages and interactive cards |

## Editing strings

1. Add the same key and interpolation parameters to both catalogs. Keep Chinese text in the Chinese locale JSON.
2. Use the typed catalog key in the consuming surface. Send error codes and parameters across boundaries so the client can render the selected language.
3. Regenerate in scope, check changed files and run `make model-i18n` for catalog or protocol changes. Follow the [integration workflow](workflow.md).

`scripts/generate-i18n.mjs` appends newly introduced native keys to `packages/i18n/native-schema.lock.json`. The ordered key list determines the schema hash. The bundled translations and schema hash determine the revision. Generated lookup tables target TypeScript, Swift on iOS, Kotlin and Rust on desktop. Keep the lock file and generated tables in the same change.

## Runtime and verification

The daemon carries locale and preference sequence in Clef. The host uses the bundled string table until a valid overlay is available. The macOS store checks the schema prefix, epoch, manifest sequence and table shape when loading a cached overlay. Invalid overlays leave bundled strings available.

`node scripts/check-i18n.mjs` checks locale keys and placeholders, native and IM consumers, hardcoded native copy and prohibited CJK text. `node scripts/generate-i18n.mjs --check` checks generated output. The update model and proofs live in `formal/i18n/SolirI18nOta.tla` and `formal/i18n/SolirI18nProofs.lean`.
