#!/usr/bin/env bash
# Pre-flight Doctor check for verify-solir.
# Verifies binaries, anti-hollowing native-spec parity, Go AST guards, production web gates, and macOS SDK.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$ROOT"

echo "==> [Doctor] Solir Verification Pre-flight (root: $ROOT)"

if [[ ! -x "$ROOT/bin/solird" ]]; then
  echo "[Doctor] bin/solird missing — building ./cmd/solird..."
  mkdir -p "$ROOT/bin"
  go build -o "$ROOT/bin/solird" ./cmd/solird
fi

echo "[Doctor] 1/5 solird version:"
"$ROOT/bin/solird" --version

echo "[Doctor] 2/5 INV-10 + anti-hollowing parity gate:"
node scripts/check-native-spec.mjs

echo "[Doctor] 3/5 Go AST & zero-escape guard:"
go run scripts/solir-go-guard.go

echo "[Doctor] 4/5 Production canvas bundle zero-mock & zero-dev-glass gates:"
if [[ -d "$ROOT/apps/canvas/dist/assets" ]]; then
  node scripts/check-prod-no-dev-glass.mjs
  node scripts/check-prod-no-mock.mjs
else
  echo "[Doctor] WARN: apps/canvas/dist/assets not built yet (run pnpm build)"
  exit 1
fi

echo "[Doctor] 5/5 macOS app bundle check (if built):"
APP="$ROOT/dist/Solir.app"
if [[ "$(uname -s)" == "Darwin" && -d "$APP" ]]; then
  for name in Solir solird slr solir-speech solir-pqc-updater; do
    binary="$APP/Contents/MacOS/$name"
    test -x "$binary" && lipo -verify_arch "$(uname -m)" "$binary" || {
      echo "DOCTOR FAIL: missing or incompatible binary $binary"
      exit 1
    }
  done
  test "$(plutil -extract CFBundleIdentifier raw "$APP/Contents/Info.plist")" = ai.solir.desktop
  codesign --verify --deep --strict "$APP"
  SDK_VER="$(otool -l "$APP/Contents/MacOS/Solir" | awk '/sdk / && !found {print $2; found=1}')"
  echo "MACOS BUNDLE OK: signed Tauri host linked against macOS SDK ${SDK_VER:-unknown}"
else
  echo "MACOS BUNDLE SKIP: dist/Solir.app not present on this host (run ./scripts/build-solir-macos-app.sh to build)"
fi

echo "DOCTOR OK: All pre-flight checks passed."
