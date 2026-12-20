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

echo "[Doctor] 2/5 INV-10 + anti-hollowing parity, Swift guard, and 4-gate i18n/Zero-CJK:"
node scripts/check-native-spec.mjs
node scripts/check-swift-guard.mjs
node scripts/check-i18n.mjs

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
if [[ "$(uname -s)" == "Darwin" && -d "$ROOT/dist/Solir.app/Contents/MacOS" ]]; then
  if [[ -e "$ROOT/dist/Solir.app/Contents/MacOS/SolirMacOS" ]]; then
    echo "DOCTOR FAIL: Legacy executable dist/Solir.app/Contents/MacOS/SolirMacOS found; app binary MUST be named Solir"
    exit 1
  fi
  if [[ ! -x "$ROOT/dist/Solir.app/Contents/MacOS/Solir" ]]; then
    echo "DOCTOR FAIL: Expected executable dist/Solir.app/Contents/MacOS/Solir missing"
    exit 1
  fi
  SDK_VER="$(otool -l "$ROOT/dist/Solir.app/Contents/MacOS/Solir" | awk '/sdk /{print $2; exit}')"
  echo "MACOS BUNDLE OK: dist/Solir.app/Contents/MacOS/Solir linked against macOS SDK ${SDK_VER:-unknown}"
else
  echo "MACOS BUNDLE SKIP: dist/Solir.app not present on this host (run ./scripts/build-solir-macos-app.sh to build)"
fi

echo "DOCTOR OK: All pre-flight checks passed."
