#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "[solir-electron] Building @solir/canvas production bundle..."
pnpm --filter @solir/canvas build:embed

echo "[solir-electron] Building @solir/electron main and preload bundles..."
pnpm --filter @solir/electron build

echo "[solir-electron] Building stripped arm64 solird daemon..."
mkdir -p bin
GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o bin/solird ./cmd/solird

ELECTRON_DIST="$ROOT_DIR/apps/electron/node_modules/electron/dist/Electron.app"
if [[ ! -d "$ELECTRON_DIST" ]]; then
  echo "[solir-electron] ERROR: Electron.app not found at $ELECTRON_DIST" >&2
  exit 1
fi

APP_DIR="$ROOT_DIR/dist/Solir-Electron.app"
rm -rf "$APP_DIR"
mkdir -p "$ROOT_DIR/dist"
ditto "$ELECTRON_DIST" "$APP_DIR"

rm -f "$APP_DIR/Contents/Resources/default_app.asar"
mkdir -p "$APP_DIR/Contents/Resources/app/dist" "$APP_DIR/Contents/Resources/bin"

cp "$ROOT_DIR/apps/electron/package.json" "$APP_DIR/Contents/Resources/app/package.json"
cp -R "$ROOT_DIR/apps/electron/dist/." "$APP_DIR/Contents/Resources/app/dist/"
cp -R "$ROOT_DIR/apps/canvas/dist" "$APP_DIR/Contents/Resources/app/canvas-dist"
cp "$ROOT_DIR/bin/solird" "$APP_DIR/Contents/Resources/bin/solird"
chmod +x "$APP_DIR/Contents/Resources/bin/solird"

if [[ -f "$ROOT_DIR/apps/macos/Resources/AppIcon.icns" ]]; then
  cp "$ROOT_DIR/apps/macos/Resources/AppIcon.icns" "$APP_DIR/Contents/Resources/electron.icns"
fi

PLIST="$APP_DIR/Contents/Info.plist"
if command -v /usr/libexec/PlistBuddy >/dev/null 2>&1 && [[ -f "$PLIST" ]]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName Solir" "$PLIST" 2>/dev/null || \
    /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string Solir" "$PLIST"
  /usr/libexec/PlistBuddy -c "Set :CFBundleName Solir" "$PLIST" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier ai.solir.electron" "$PLIST" 2>/dev/null || true
fi

prune_lproj_dir() {
  local target_dir="$1"
  if [[ ! -d "$target_dir" ]]; then
    return
  fi
  find "$target_dir" -maxdepth 1 -type d -name "*.lproj" | while read -r lproj; do
    local base
    base="$(basename "$lproj")"
    case "$base" in
      en.lproj|en_US.lproj|zh_CN.lproj|zh-Hans.lproj|Base.lproj)
        ;;
      *)
        rm -rf "$lproj"
        ;;
    esac
  done
}

echo "[solir-electron] Pruning non en/zh-CN locale packs..."
prune_lproj_dir "$APP_DIR/Contents/Resources"
prune_lproj_dir "$APP_DIR/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources"
prune_lproj_dir "$APP_DIR/Contents/Frameworks/Electron Framework.framework/Resources"

codesign --force --deep --sign - "$APP_DIR" >/dev/null 2>&1 || true

APP_SIZE="$(du -sh "$APP_DIR" | awk '{print $1}')"
echo "[solir-electron] Built $APP_DIR ($APP_SIZE)"
