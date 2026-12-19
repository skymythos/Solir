#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

normalize_arch() {
  case "$1" in
    arm64|aarch64) printf 'arm64' ;;
    x86_64|amd64|x64) printf 'x86_64' ;;
    *)
      echo "[solir-electron] ERROR: Unsupported architecture: $1" >&2
      exit 1
      ;;
  esac
}

TARGET_ARCH="$(normalize_arch "${SOLIR_ARCH:-$(uname -m)}")"
if [[ "$TARGET_ARCH" == "arm64" ]]; then
  GO_ARCH="arm64"
  ELECTRON_ARCH="arm64"
else
  GO_ARCH="amd64"
  ELECTRON_ARCH="x64"
fi

if [[ -n "${SOLIR_APP_VERSION:-}" ]]; then
  APP_VERSION="${SOLIR_APP_VERSION#v}"
else
  APP_VERSION="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT_DIR/apps/electron/package.json" | head -n 1)"
  APP_VERSION="${APP_VERSION:-1.0.0}"
fi
BUILD_NUMBER="${SOLIR_BUILD_NUMBER:-${APP_VERSION%%-*}}"
SIGN_IDENTITY="${SOLIR_CODESIGN_IDENTITY:--}"
MAIN_ENTITLEMENTS="$ROOT_DIR/apps/electron/entitlements.mac.plist"
SPEECH_ENTITLEMENTS="$ROOT_DIR/apps/electron/entitlements.speech.plist"

echo "[solir-electron] Building @solir/canvas production bundle..."
pnpm --filter @solir/canvas build:embed

echo "[solir-electron] Building @solir/electron main, preload, and native helpers ($TARGET_ARCH)..."
SOLIR_ARCH="$TARGET_ARCH" pnpm --filter @solir/electron build

echo "[solir-electron] Building stripped $TARGET_ARCH solird daemon..."
mkdir -p bin
GOOS=darwin GOARCH="$GO_ARCH" CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o bin/solird ./cmd/solird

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
    local mantle_current="$pkg_dir/dist/Electron.app/Contents/Frameworks/Mantle.framework/Versions/Current"
    if [[ "$(uname -s)" == "Darwin" ]] && [[ ! -L "$mantle_current" ]]; then
      echo "[solir-electron] Detected flattened macOS framework symlinks in Electron.app; forcing clean reinstall..."
      rm -rf "$pkg_dir/dist" "$pkg_dir/path.txt"
    else
      if [[ ! -f "$pkg_dir/path.txt" ]]; then
        printf 'Electron.app/Contents/MacOS/Electron' > "$pkg_dir/path.txt"
      fi
      return 0
    fi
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
    for zip_cand in "$HOME"/Library/Caches/electron/*/electron-v"$ver"-darwin-"${ELECTRON_ARCH}".zip; do
      if [[ -f "$zip_cand" ]]; then
        cached_zip="$zip_cand"
        break
      fi
    done
  fi
  if [[ -z "$cached_zip" ]]; then
    for zip_cand in "$HOME"/Library/Caches/electron/*/electron-*-darwin-"${ELECTRON_ARCH}".zip; do
      if [[ -f "$zip_cand" ]]; then
        cached_zip="$zip_cand"
        break
      fi
    done
  fi
  if [[ -n "$cached_zip" ]]; then
    echo "[solir-electron] Unpacking cached Electron binary via /usr/bin/unzip from $cached_zip..."
    mkdir -p "$pkg_dir/dist"
    /usr/bin/unzip -q -o "$cached_zip" -d "$pkg_dir/dist"
    printf 'Electron.app/Contents/MacOS/Electron' > "$pkg_dir/path.txt"
    return 0
  fi
  if [[ -f "$pkg_dir/install.js" ]] && command -v node >/dev/null 2>&1; then
    echo "[solir-electron] Installing Electron binary for darwin-$ELECTRON_ARCH via install.js..."
    npm_config_platform=darwin npm_config_arch="$ELECTRON_ARCH" node "$pkg_dir/install.js"
  fi
}

set_plist_string() {
  local plist="$1"
  local key="$2"
  local val="$3"
  /usr/libexec/PlistBuddy -c "Set :$key $val" "$plist" 2>/dev/null || \
    /usr/libexec/PlistBuddy -c "Add :$key string $val" "$plist"
}

sign_item() {
  local target="$1"
  local entitlements="${2:-}"
  if [[ ! -e "$target" ]]; then
    return 0
  fi
  local args=(--force --sign "$SIGN_IDENTITY")
  if [[ "$SIGN_IDENTITY" != "-" ]]; then
    args+=(--options runtime)
    if [[ "$SIGN_IDENTITY" == Developer\ ID\ Application* ]] || [[ "${SOLIR_CODESIGN_TIMESTAMP:-0}" == "1" ]]; then
      args+=(--timestamp)
    fi
    if [[ -n "$entitlements" ]] && [[ -f "$entitlements" ]]; then
      args+=(--entitlements "$entitlements")
    fi
  fi
  codesign "${args[@]}" "$target"
}

sign_app_bundle() {
  local app="$1"
  echo "[solir-electron] Signing bundle inside-out with identity: $SIGN_IDENTITY"
  sign_item "$app/Contents/Resources/bin/solird"
  sign_item "$app/Contents/Resources/bin/solir-speech" "$SPEECH_ENTITLEMENTS"
  sign_item "$app/Contents/Resources/app/dist/native/solir_macos_chrome.node"

  local fw="$app/Contents/Frameworks"
  local lib
  for lib in "$fw/Electron Framework.framework/Versions/A/Libraries/"*.dylib; do
    if [[ -f "$lib" ]]; then
      sign_item "$lib"
    fi
  done
  sign_item "$fw/Electron Framework.framework/Versions/A/Helpers/chrome_crashpad_handler"
  sign_item "$fw/Squirrel.framework/Versions/A/Resources/ShipIt"
  sign_item "$fw/Mantle.framework"
  sign_item "$fw/ReactiveObjC.framework"
  sign_item "$fw/Squirrel.framework"
  sign_item "$fw/Electron Framework.framework"

  local helper
  for helper in \
    "$fw/Electron Helper (GPU).app" \
    "$fw/Electron Helper (Plugin).app" \
    "$fw/Electron Helper (Renderer).app" \
    "$fw/Electron Helper.app"; do
    if [[ -d "$helper" ]]; then
      sign_item "$helper" "$MAIN_ENTITLEMENTS"
    fi
  done

  sign_item "$app" "$MAIN_ENTITLEMENTS"
  codesign --verify --deep --strict --verbose=2 "$app"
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
  SPEECH_SRC="$ROOT_DIR/apps/electron/dist/native/solir-speech"
  if [[ ! -x "$SPEECH_SRC" ]]; then
    echo "[solir-electron] ERROR: Missing bundled macOS speech helper at $SPEECH_SRC" >&2
    exit 1
  fi
  cp "$SPEECH_SRC" "$APP_DIR/Contents/Resources/bin/solir-speech"
  chmod +x "$APP_DIR/Contents/Resources/bin/solir-speech"
  rm -f "$APP_DIR/Contents/Resources/app/dist/native/solir-speech"
fi

if [[ -f "$ROOT_DIR/apps/macos/Resources/AppIcon.icns" ]]; then
  cp "$ROOT_DIR/apps/macos/Resources/AppIcon.icns" "$APP_DIR/Contents/Resources/electron.icns"
fi

PLIST="$APP_DIR/Contents/Info.plist"
if command -v /usr/libexec/PlistBuddy >/dev/null 2>&1 && [[ -f "$PLIST" ]]; then
  set_plist_string "$PLIST" "CFBundleDisplayName" "Solir"
  set_plist_string "$PLIST" "CFBundleName" "Solir"
  set_plist_string "$PLIST" "CFBundleIdentifier" "ai.solir.electron"
  set_plist_string "$PLIST" "CFBundleShortVersionString" "$APP_VERSION"
  set_plist_string "$PLIST" "CFBundleVersion" "$BUILD_NUMBER"
  set_plist_string "$PLIST" "LSMinimumSystemVersion" "14.0"
  set_plist_string "$PLIST" "NSMicrophoneUsageDescription" "Solir uses your microphone for private, on-device voice dictation with zero cloud uploads."
  set_plist_string "$PLIST" "NSSpeechRecognitionUsageDescription" "Solir uses Apple on-device speech recognition to transcribe voice dictation locally."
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

verify_binary_arch() {
  local target="$1"
  local archs
  archs="$(lipo -archs "$target")"
  case " $archs " in
    *" $TARGET_ARCH "*) ;;
    *)
      echo "[solir-electron] ERROR: Expected $TARGET_ARCH in $target, got: $archs" >&2
      exit 1
      ;;
  esac
}

if [[ "$(uname -s)" == "Darwin" ]]; then
  verify_binary_arch "$APP_DIR/Contents/MacOS/Electron"
  verify_binary_arch "$APP_DIR/Contents/Resources/bin/solird"
  verify_binary_arch "$APP_DIR/Contents/Resources/bin/solir-speech"
  verify_binary_arch "$APP_DIR/Contents/Resources/app/dist/native/solir_macos_chrome.node"
  sign_app_bundle "$APP_DIR"
fi

APP_SIZE="$(du -sh "$APP_DIR" | awk '{print $1}')"
echo "[solir-electron] Built $APP_DIR ($APP_SIZE, version $APP_VERSION)"
