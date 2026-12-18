#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT_DIR/apps/electron/native/solir-speech/main.swift"
OUT_DIR="$ROOT_DIR/apps/electron/dist/native"
OUT_BIN="$OUT_DIR/solir-speech"

if [[ "$(uname -s)" != "Darwin" ]]; then
  exit 0
fi

normalize_arch() {
  case "$1" in
    arm64|aarch64) printf 'arm64' ;;
    x86_64|amd64|x64) printf 'x86_64' ;;
    *)
      echo "[solir-speech] ERROR: Unsupported architecture: $1" >&2
      exit 1
      ;;
  esac
}

TARGET_ARCH="$(normalize_arch "${SOLIR_ARCH:-$(uname -m)}")"
SDK_PATH="$(xcrun --show-sdk-path)"

mkdir -p "$OUT_DIR"
swiftc -O -parse-as-library -target "${TARGET_ARCH}-apple-macos14.0" -sdk "$SDK_PATH" \
  -framework Foundation \
  -framework Speech \
  -framework AVFoundation \
  "$SRC" \
  -o "$OUT_BIN"
chmod +x "$OUT_BIN"

ARCHS="$(lipo -archs "$OUT_BIN")"
case " $ARCHS " in
  *" $TARGET_ARCH "*) ;;
  *)
    echo "[solir-speech] ERROR: Expected $TARGET_ARCH in $OUT_BIN, got: $ARCHS" >&2
    exit 1
    ;;
esac

ls -lh "$OUT_BIN"
