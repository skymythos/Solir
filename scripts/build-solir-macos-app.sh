#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SIGN_IDENTITY="${SOLIR_CODESIGN_IDENTITY:--}"
APP_VERSION="${SOLIR_APP_VERSION:-1.0.0}"
APP_VERSION="${APP_VERSION#v}"

echo "[solir-macos] Building @solir/canvas production WebView bundle..."
pnpm --filter @solir/canvas build:embed

echo "[solir-macos] Building Go binaries (solird, slr)..."
mkdir -p bin
go build -o bin/solird ./cmd/solird
go build -o bin/slr ./cmd/slr

echo "[solir-macos] Building solir-speech helper..."
bash "$ROOT_DIR/scripts/build-solir-speech.sh"

echo "[solir-macos] Building Rust Tauri 2 shell and sidecars (release)..."
cargo build --release -p solir-desktop-shell -p pqc-updater -p terminal-host

APP_DIR="$ROOT_DIR/dist/Solir.app"
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

cp "$ROOT_DIR/target/release/Solir" "$APP_DIR/Contents/MacOS/Solir"
cp "$ROOT_DIR/bin/solird" "$APP_DIR/Contents/MacOS/solird"
cp "$ROOT_DIR/bin/slr" "$APP_DIR/Contents/MacOS/slr"
if [[ -f "$ROOT_DIR/bin/solir-speech" ]]; then
  cp "$ROOT_DIR/bin/solir-speech" "$APP_DIR/Contents/MacOS/solir-speech"
fi
cp "$ROOT_DIR/target/release/solir-pqc-updater" "$APP_DIR/Contents/MacOS/solir-pqc-updater"
cp "$ROOT_DIR/target/release/solir-terminal-host" "$APP_DIR/Contents/MacOS/solir-terminal-host"
chmod +x "$APP_DIR/Contents/MacOS/"*

CUA_DRIVER_SRC="${CUA_DRIVER_BIN:-$(command -v cua-driver 2>/dev/null || echo "$HOME/.local/bin/cua-driver")}"
if [[ -x "$CUA_DRIVER_SRC" ]]; then
  cp "$CUA_DRIVER_SRC" "$APP_DIR/Contents/MacOS/cua-driver"
  chmod +x "$APP_DIR/Contents/MacOS/cua-driver"
fi

if [[ -f "$ROOT_DIR/apps/desktop/src-tauri/icons/icon.icns" ]]; then
  cp "$ROOT_DIR/apps/desktop/src-tauri/icons/icon.icns" "$APP_DIR/Contents/Resources/AppIcon.icns"
fi
if [[ -f "$ROOT_DIR/apps/desktop/src-tauri/icons/AppIcon-Light.png" ]]; then
  cp "$ROOT_DIR/apps/desktop/src-tauri/icons/AppIcon-Light.png" "$APP_DIR/Contents/Resources/AppIcon-Light.png"
fi
if [[ -f "$ROOT_DIR/apps/desktop/src-tauri/icons/AppIcon-Dark.png" ]]; then
  cp "$ROOT_DIR/apps/desktop/src-tauri/icons/AppIcon-Dark.png" "$APP_DIR/Contents/Resources/AppIcon-Dark.png"
fi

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
  <string>1</string>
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

if [[ -f "$APP_DIR/Contents/MacOS/solir-speech" && -f "$ROOT_DIR/apps/desktop/entitlements.speech.plist" ]]; then
  codesign "${SIGN_FLAGS[@]}" --entitlements "$ROOT_DIR/apps/desktop/entitlements.speech.plist" "$APP_DIR/Contents/MacOS/solir-speech"
fi
for helper in solird slr solir-pqc-updater solir-terminal-host cua-driver; do
  if [[ -f "$APP_DIR/Contents/MacOS/$helper" ]]; then
    codesign "${SIGN_FLAGS[@]}" "$APP_DIR/Contents/MacOS/$helper"
  fi
done
if [[ -f "$ROOT_DIR/apps/desktop/entitlements.mac.plist" ]]; then
  codesign "${SIGN_FLAGS[@]}" --entitlements "$ROOT_DIR/apps/desktop/entitlements.mac.plist" "$APP_DIR"
else
  codesign "${SIGN_FLAGS[@]}" "$APP_DIR"
fi

echo "[solir-macos] Built $APP_DIR"
