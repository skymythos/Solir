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

ensure_electron_binary() {
  local pkg_dir=""
  if [[ -d "$ROOT_DIR/apps/electron/node_modules/electron" ]]; then
    pkg_dir="$(cd "$ROOT_DIR/apps/electron/node_modules/electron" && pwd -P)"
  else
    local candidate
    for candidate in "$ROOT_DIR"/node_modules/.pnpm/electron@*/node_modules/electron; do
      if [[ -d "$candidate" ]]; then
        pkg_dir="$candidate"
        break
      fi
    done
  fi
  if [[ -z "$pkg_dir" ]]; then
    return 0
  fi
  if [[ -d "$pkg_dir/dist/Electron.app" ]]; then
    if [[ ! -f "$pkg_dir/path.txt" ]]; then
      printf 'Electron.app/Contents/MacOS/Electron' > "$pkg_dir/path.txt"
    fi
    return 0
  fi
  if [[ "$(uname -s)" != "Darwin" ]] || [[ ! -x /usr/bin/unzip ]]; then
    return 0
  fi
  local ver=""
  if [[ -f "$pkg_dir/package.json" ]]; then
    ver="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$pkg_dir/package.json" | head -n 1)"
  fi
  local cached_zip=""
  local zip_cand
  if [[ -n "$ver" ]]; then
    for zip_cand in "$HOME"/Library/Caches/electron/*/electron-v"$ver"-darwin-arm64.zip; do
      if [[ -f "$zip_cand" ]]; then
        cached_zip="$zip_cand"
        break
      fi
    done
  fi
  if [[ -z "$cached_zip" ]]; then
    for zip_cand in "$HOME"/Library/Caches/electron/*/electron-*-darwin-arm64.zip; do
      if [[ -f "$zip_cand" ]]; then
        cached_zip="$zip_cand"
        break
      fi
    done
  fi
  if [[ -z "$cached_zip" ]]; then
    return 0
  fi
  echo "[solir-electron] Unpacking cached Electron binary via /usr/bin/unzip from $cached_zip..."
  mkdir -p "$pkg_dir/dist"
  /usr/bin/unzip -q -o "$cached_zip" -d "$pkg_dir/dist"
  printf 'Electron.app/Contents/MacOS/Electron' > "$pkg_dir/path.txt"
}

ensure_electron_binary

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

if [[ "$(uname -s)" == "Darwin" ]]; then
  CHROME_NODE="$APP_DIR/Contents/Resources/app/dist/native/solir_macos_chrome.node"
  if [[ ! -f "$CHROME_NODE" ]]; then
    echo "[solir-electron] ERROR: Missing bundled macOS chrome addon at $CHROME_NODE" >&2
    exit 1
  fi
fi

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
