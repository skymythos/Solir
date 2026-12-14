#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT_DIR/apps/electron/native/solir-speech/main.swift"
OUT_DIR="$ROOT_DIR/apps/electron/dist/native"
OUT_BIN="$OUT_DIR/solir-speech"

if [[ "$(uname -s)" != "Darwin" ]]; then
  exit 0
fi

mkdir -p "$OUT_DIR"
swiftc -O -parse-as-library -target arm64-apple-macos14.0 \
  -framework Foundation \
  -framework Speech \
  -framework AVFoundation \
  "$SRC" \
  -o "$OUT_BIN"
chmod +x "$OUT_BIN"
ls -lh "$OUT_BIN"
