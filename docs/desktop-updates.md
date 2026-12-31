# Desktop stable channel

The macOS release workflow can publish updates alongside the existing DMGs. It runs the deep audit before both architecture builds. Enable the channel only for a repository with anonymously readable, mutable GitHub Release assets. Use a stable dispatch to sign both architectures. Ordinary manual builds and prereleases keep the DMG path.

## Configure the repository

Use the existing Apple Developer ID and notary credentials. Set the following GitHub Actions variables before publishing a stable release.

| Variable | Value |
| --- | --- |
| `SOLIR_DESKTOP_UPDATES` | `true` enables production of signed update assets. Unset disables it. |
| `SOLIR_DESKTOP_UPDATE_KEYS` | Compact public JSON. Use `tauri` for the base64 public key from the Tauri signer and `hybrid` for the object with `ed25519Pk` and `mlDsa87Pk` byte arrays. |
| `SOLIR_DESKTOP_UPDATE_SOURCES` | Reviewed source builds grouped by architecture. Start with `{"arm64":[],"x86_64":[]}`. |

Supply these separately as GitHub Actions secrets.

| Secret | Value |
| --- | --- |
| `SOLIR_TAURI_SIGNING_PRIVATE_KEY` | Contents of the Tauri signing key file |
| `SOLIR_TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Required password for the encrypted signing key |
| `SOLIR_UPDATE_SEEDS_BASE64` | Base64 of the 32 raw Ed25519 seed bytes followed by the 32 raw ML-DSA-87 seed bytes |

Keep private keys out of the repository, logs and build artifact directories. The release job limits signing secrets to the signing step. The packager passes seeds to the hybrid signer through stdin. It checks the returned public keys and the Tauri key ID against the configured public material. The client verifies the actual signatures.

## Publish and maintain

Use the release commit from a clean checkout on macOS with Python 3.11 or newer and the authenticated GitHub CLI. Pin the exact version in Cargo.toml, Cargo.lock and tauri.conf.json. Keep the source commit and its trusted compact public key JSON independently available. Use a new release branch for each version. Do not create a tag or a public release first.

```sh
git push origin "HEAD:refs/heads/release/desktop-v$VERSION"
gh workflow run release-macos.yml --repo skymythos/Solir \
  --ref "release/desktop-v$VERSION" -f stable=true -f version="$VERSION" -f notes="$NOTES"
cargo build --locked --release -p pqc-updater --bin solir-pqc-updater
python3 scripts/publish-desktop.py --run "$RUN_ID" --commit "$(git rev-parse HEAD)" \
  --previous "$PREVIOUS_VERSION" --keys "$PUBLIC_KEY_JSON" --notes "$NOTES"
```

The previous version is a decimal version without the tag prefix. Review the exact commit, workflow and identities. The verifier checks the successful release and quick runs, the DMG and archive CDHashes, embedded trust roots, Apple assessments, stapled tickets, hybrid signatures, hashes and source offers. The signing job checks the Tauri signer key ID. Tauri verifies the archive signature before installation. Repeat the publisher command with `--publish` to create a draft, verify all uploaded digests, recheck the previous release and publish. Serialize publication with other maintainers. A failed upload leaves a private draft for inspection. Remove a failed draft before retrying. Never overwrite a public tag. Publication by the maintainer triggers the existing website notification.

Bootstrap from the v0.1.3 DMG-only channel with empty source lists. Install the first update-enabled release from its DMG. For each later release, add the previously verified identities to `SOLIR_DESKTOP_UPDATE_SOURCES` before dispatch. Retain up to 32 unique older builds per architecture. A source identity contains a version and the 40 lowercase hexadecimal characters of the app CDHash. Cross-check each identity against the trusted app with `codesign -dvvv --arch <arch> Solir.app` and its bundle version. Preserve the public keys across releases.

Each version component must be canonical decimal below 1000. Provide up to 20 plain highlights of up to 500 UTF-8 bytes each. The client requests `solir-<arch>-<CDHash>.json` under `https://github.com/skymythos/Solir/releases/latest/download/`. Each proof binds the previous build to the new version, CDHash, notes, tagged archive URL, size, SHA-256 and Tauri signature. A missing offer is normal. Verify public downloads from the previous build before announcing availability.

Proofs expire after 30 days. Publish a higher version with the supported source list to refresh availability. To stop advertising an update, withdraw the affected offer. Clients that have already downloaded it can still install until expiry. Disabling the variable affects future builds and does not revoke existing signatures.


## Local verification

Run `python3 scripts/desktop-release-test.py` for the fixture checks. For an isolated end-to-end rehearsal, prepare a signed, versioned `Solir.app`, `target/release/solir-pqc-updater`, Tauri CLI 2.13.0 and disposable signing material. Use the same public keys in both builds. Set `SOLIR_DESKTOP_UPDATE_CHANNEL` at compile time to the test HTTPS asset directory, ending in a slash. Keep private files outside the served directory and use a fresh output directory.

```sh
python3 scripts/desktop-release.py \
  --app dist/Solir.app --arch arm64 --version "$NEXT_VERSION" \
  --base-url "$ASSET_DIRECTORY_URL" --out "$PUBLIC_DIR" \
  --sources="$REVIEWED_ARM64_SOURCES" --notes="$RELEASE_NOTES" \
  --key-file "$TAURI_KEY_FILE" --seeds-file "$RAW_SEEDS_FILE"
```

The local source argument is the single architecture's JSON array. Run the command from the repository root. The package limit is 256 MiB and each proof must fit in 64 KiB. No asset upload occurs in the local command.
