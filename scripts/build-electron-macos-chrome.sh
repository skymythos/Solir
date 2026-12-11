#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "[solir-macos-chrome] Skipping macOS native chrome build on $(uname -s)"
  exit 0
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NATIVE_DIR="$ROOT_DIR/apps/electron/native/solir-macos-chrome"
OUT_DIR="$ROOT_DIR/apps/electron/dist/native"
BUILD_TMP="$(mktemp -d "${TMPDIR:-/tmp}/solir-macos-chrome.XXXXXX")"
trap 'rm -rf "$BUILD_TMP"' EXIT

SDK_PATH="$(xcrun --show-sdk-path)"
NODE_BIN="$(command -v node)"
NODE_INC="$(cd "$(dirname "$NODE_BIN")/.." && pwd)/include/node"

if [[ ! -f "$NODE_INC/node_api.h" ]]; then
  echo "[solir-macos-chrome] ERROR: node_api.h not found at $NODE_INC" >&2
  exit 1
fi

I18N_GEN="$ROOT_DIR/apps/macos/Sources/SolirMacOS/Generated/SolirI18n.gen.swift"
BRAND_ICONS="$ROOT_DIR/apps/macos/Sources/SolirMacOS/SolirBrandIcons.swift"
WINDOW_CHROME="$ROOT_DIR/apps/macos/Sources/SolirMacOS/SolirWindowChrome.swift"
for required_src in "$I18N_GEN" "$BRAND_ICONS" "$WINDOW_CHROME"; do
  if [[ ! -f "$required_src" ]]; then
    echo "[solir-macos-chrome] ERROR: Missing required Swift source at $required_src" >&2
    exit 1
  fi
done

mkdir -p "$OUT_DIR"

swiftc \
  -O \
  -parse-as-library \
  -whole-module-optimization \
  -module-name SolirMacChrome \
  -target arm64-apple-macosx26.0 \
  -sdk "$SDK_PATH" \
  -c \
  "$I18N_GEN" \
  "$BRAND_ICONS" \
  "$WINDOW_CHROME" \
  "$NATIVE_DIR/SolirMacChromeStrings.swift" \
  "$NATIVE_DIR/SolirMacChromeEffortSlider.swift" \
  "$NATIVE_DIR/SolirMacChromeSlashPickerView.swift" \
  "$NATIVE_DIR/SolirMacChromeTopBarView.swift" \
  "$NATIVE_DIR/SolirMacChromeComposerView.swift" \
  "$NATIVE_DIR/SolirMacChromeSidebarView.swift" \
  "$NATIVE_DIR/SolirMacChromeInspectorView.swift" \
  "$NATIVE_DIR/SolirMacChromeBridge.swift" \
  -o "$BUILD_TMP/SolirMacChrome.o"

clang \
  -O2 \
  -Wall \
  -Wextra \
  -Werror \
  -fPIC \
  -arch arm64 \
  -mmacosx-version-min=26.0 \
  -isysroot "$SDK_PATH" \
  -I"$NODE_INC" \
  -c "$NATIVE_DIR/napi_bridge.c" \
  -o "$BUILD_TMP/napi_bridge.o"

swiftc \
  -target arm64-apple-macosx26.0 \
  -sdk "$SDK_PATH" \
  -emit-library \
  "$BUILD_TMP/SolirMacChrome.o" \
  "$BUILD_TMP/napi_bridge.o" \
  -o "$OUT_DIR/solir_macos_chrome.node" \
  -framework AppKit \
  -framework SwiftUI \
  -framework Foundation \
  -Xlinker -undefined -Xlinker dynamic_lookup

ls -lh "$OUT_DIR/solir_macos_chrome.node"
