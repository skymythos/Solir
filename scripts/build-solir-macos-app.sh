#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SIGN_IDENTITY="${SOLIR_CODESIGN_IDENTITY:--}"
TARGET_ARCH="${SOLIR_ARCH:-$(uname -m)}"
if [[ "$(uname -s)" != Darwin || "$TARGET_ARCH" != "$(uname -m)" ]]; then
  echo "Build the macOS bundle on a matching macOS host." >&2
  exit 1
fi
APP_VERSION="${SOLIR_APP_VERSION:-$(node -p 'require("./apps/desktop/src-tauri/tauri.conf.json").version')}"
BUILD_NUMBER="${SOLIR_BUILD_NUMBER:-1}"
APP_VERSION="${APP_VERSION#v}"

if [[ ! "$APP_VERSION" =~ ^[0-9]+(\.[0-9]+){1,2}$ || ! "$BUILD_NUMBER" =~ ^[0-9]+$ ]]; then
  echo "Expected a numeric application version and build number." >&2
  exit 1
fi

pnpm build
pnpm check:prod-glass

make build
bash scripts/build-solir-speech.sh
case "${SOLIR_BUILD_PROFILE:-release}" in
  release) profile=release; cargo_profile=release ;;
  debug) profile=debug; cargo_profile=dev ;;
  *) echo "Expected release or debug build profile." >&2; exit 1 ;;
esac
cargo build --locked --profile "$cargo_profile" --bins -p solir-desktop-shell -p pqc-updater
target_dir="$(cargo metadata --locked --format-version 1 --no-deps | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).target_directory')"

APP_DIR="$ROOT_DIR/dist/Solir.app"
rm -rf "$APP_DIR"
BIN="$APP_DIR/Contents/MacOS"
mkdir -p "$BIN" "$APP_DIR/Contents/Resources"

cp "$target_dir/$profile/Solir" "$target_dir/$profile/solir-pqc-updater" bin/solird bin/slr bin/solir-speech "$BIN/"

CUA_DRIVER_SRC="${CUA_DRIVER_BIN:-$(command -v cua-driver 2>/dev/null || echo "$HOME/.local/bin/cua-driver")}"
if [[ -x "$CUA_DRIVER_SRC" ]]; then
  if ! lipo "$CUA_DRIVER_SRC" -verify_arch "$TARGET_ARCH"; then
    echo "cua-driver at $CUA_DRIVER_SRC does not support architecture $TARGET_ARCH." >&2
    exit 1
  fi
  CUA_ARCHS="$(lipo "$CUA_DRIVER_SRC" -archs)"
  if [[ "$CUA_ARCHS" == *" "* ]]; then
    lipo "$CUA_DRIVER_SRC" -thin "$TARGET_ARCH" -output "$APP_DIR/Contents/MacOS/cua-driver"
  else
    cp "$CUA_DRIVER_SRC" "$APP_DIR/Contents/MacOS/cua-driver"
  fi
  chmod 0755 "$APP_DIR/Contents/MacOS/cua-driver"
elif [[ "${SOLIR_REQUIRE_CUA_DRIVER:-0}" == "1" ]]; then
  echo "Missing cua-driver. Set CUA_DRIVER_BIN." >&2
  exit 1
fi

cp apps/desktop/src-tauri/icons/icon.icns "$APP_DIR/Contents/Resources/AppIcon.icns"
cp apps/desktop/src-tauri/icons/AppIcon-{Light,Dark}.png "$APP_DIR/Contents/Resources/"

cat > "$APP_DIR/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>Solir</string>
  <key>CFBundleExecutable</key>
  <string>Solir</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>ai.solir.desktop</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Solir</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${APP_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${BUILD_NUMBER}</string>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key>
      <string>ai.solir.desktop.thread</string>
      <key>CFBundleURLSchemes</key>
      <array><string>solir</string></array>
    </dict>
  </array>
  <key>NSCameraUsageDescription</key>
  <string>Use the camera on websites you approve.</string>
  <key>NSMicrophoneUsageDescription</key>
  <string>Use the microphone for dictation and websites you approve.</string>
  <key>NSSpeechRecognitionUsageDescription</key>
  <string>Solir uses speech recognition to transcribe dictation.</string>
  <key>NSAppleEventsUsageDescription</key>
  <string>Control applications you approve during desktop automation.</string>
  <key>LSMinimumSystemVersion</key>
  <string>26.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
</dict>
</plist>
EOF

SIGN_FLAGS=(--force --sign "$SIGN_IDENTITY")
if [[ "$SIGN_IDENTITY" == Developer\ ID\ Application* ]]; then
  SIGN_FLAGS+=(--options runtime --timestamp)
fi

codesign "${SIGN_FLAGS[@]}" --entitlements apps/desktop/entitlements.speech.plist "$BIN/solir-speech"
if [[ -f "$BIN/cua-driver" ]]; then
  codesign "${SIGN_FLAGS[@]}" --entitlements apps/desktop/entitlements.mac.plist "$BIN/cua-driver"
fi
for helper in solird slr solir-pqc-updater; do
  if [[ -f "$BIN/$helper" ]]; then
    codesign "${SIGN_FLAGS[@]}" "$BIN/$helper"
  fi
done
codesign "${SIGN_FLAGS[@]}" --entitlements apps/desktop/entitlements.mac.plist "$APP_DIR"
codesign --verify --deep --strict "$APP_DIR"

echo "[solir-macos] Built $APP_DIR"
