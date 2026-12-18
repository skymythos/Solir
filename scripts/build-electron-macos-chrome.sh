#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "[solir-macos-chrome] Skipping macOS native glass backing build on $(uname -s)"
  exit 0
fi

normalize_arch() {
  case "$1" in
    arm64|aarch64) printf 'arm64' ;;
    x86_64|amd64|x64) printf 'x86_64' ;;
    *)
      echo "[solir-macos-chrome] ERROR: Unsupported architecture: $1" >&2
      exit 1
      ;;
  esac
}

TARGET_ARCH="$(normalize_arch "${SOLIR_ARCH:-$(uname -m)}")"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NATIVE_DIR="$ROOT_DIR/apps/electron/native/solir-macos-chrome"
OUT_DIR="$ROOT_DIR/apps/electron/dist/native"
BUILD_TMP="$(mktemp -d "${TMPDIR:-/tmp}/solir-macos-chrome.XXXXXX")"
trap 'rm -rf "$BUILD_TMP"' EXIT

SDK_PATH="$(xcrun --show-sdk-path)"
NODE_BIN="$(node -p 'process.execPath' 2>/dev/null || command -v node)"
NODE_INC="$(cd "$(dirname "$NODE_BIN")/.." && pwd)/include/node"

if [[ ! -f "$NODE_INC/node_api.h" ]]; then
  echo "[solir-macos-chrome] ERROR: node_api.h not found at $NODE_INC" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

swiftc \
  -O \
  -parse-as-library \
  -whole-module-optimization \
  -module-name SolirMacGlass \
  -target "${TARGET_ARCH}-apple-macosx26.0" \
  -sdk "$SDK_PATH" \
  -c \
  "$NATIVE_DIR/SolirMacGlassBacking.swift" \
  -o "$BUILD_TMP/SolirMacGlass.o"

clang \
  -O2 \
  -Wall \
  -Wextra \
  -Werror \
  -fPIC \
  -arch "$TARGET_ARCH" \
  -mmacosx-version-min=26.0 \
  -isysroot "$SDK_PATH" \
  -I"$NODE_INC" \
  -c "$NATIVE_DIR/napi_bridge.c" \
  -o "$BUILD_TMP/napi_bridge.o"

swiftc \
  -target "${TARGET_ARCH}-apple-macosx26.0" \
  -sdk "$SDK_PATH" \
  -emit-library \
  "$BUILD_TMP/SolirMacGlass.o" \
  "$BUILD_TMP/napi_bridge.o" \
  -o "$OUT_DIR/solir_macos_chrome.node" \
  -framework AppKit \
  -framework QuartzCore \
  -framework Foundation \
  -Xlinker -undefined -Xlinker dynamic_lookup

ARCHS="$(lipo -archs "$OUT_DIR/solir_macos_chrome.node")"
case " $ARCHS " in
  *" $TARGET_ARCH "*) ;;
  *)
    echo "[solir-macos-chrome] ERROR: Expected $TARGET_ARCH in $OUT_DIR/solir_macos_chrome.node, got: $ARCHS" >&2
    exit 1
    ;;
esac

ls -lh "$OUT_DIR/solir_macos_chrome.node"
