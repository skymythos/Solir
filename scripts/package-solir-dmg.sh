#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "[solir-dmg] ERROR: DMG packaging requires macOS" >&2
  exit 1
fi

normalize_arch() {
  case "$1" in
    arm64|aarch64) printf 'arm64' ;;
    x86_64|amd64|x64) printf 'x86_64' ;;
    *)
      echo "[solir-dmg] ERROR: Unsupported architecture: $1" >&2
      exit 1
      ;;
  esac
}

SIGN_IDENTITY="${SOLIR_CODESIGN_IDENTITY:-}"
DO_NOTARIZE=0
ARCH_INPUT=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch)
      if [[ -z "${2:-}" ]]; then
        echo "[solir-dmg] ERROR: --arch requires a value (arm64 or x86_64)" >&2
        exit 1
      fi
      ARCH_INPUT="$2"
      shift 2
      ;;
    --sign)
      SIGN_IDENTITY="${2:-}"
      shift 2
      ;;
    --notarize)
      DO_NOTARIZE=1
      shift
      ;;
    *)
      echo "[solir-dmg] ERROR: Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

SIGN_IDENTITY="${SIGN_IDENTITY:--}"

if [[ "$DO_NOTARIZE" == "1" ]] && [[ "$SIGN_IDENTITY" != Developer\ ID\ Application* ]]; then
  echo "[solir-dmg] ERROR: --notarize requires a 'Developer ID Application' signing identity (detected: $SIGN_IDENTITY)" >&2
  exit 1
fi

ARCH="$(normalize_arch "${ARCH_INPUT:-${SOLIR_ARCH:-$(uname -m)}}")"
SOLIR_ARCH="$ARCH" SOLIR_BUILD_PROFILE=release SOLIR_CODESIGN_IDENTITY="$SIGN_IDENTITY" bash scripts/build-solir-macos-app.sh
APP_VERSION="$(plutil -extract CFBundleShortVersionString raw dist/Solir.app/Contents/Info.plist)"
DMG_PATH="$ROOT_DIR/dist/Solir-${APP_VERSION}-${ARCH}.dmg"
SHA_PATH="${DMG_PATH}.sha256"

STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/solir-dmg-stage.XXXXXX")"
cleanup_stage() {
  rm -rf "$STAGE_DIR"
}
trap cleanup_stage EXIT

ditto "$ROOT_DIR/dist/Solir.app" "$STAGE_DIR/Solir.app"
ln -s /Applications "$STAGE_DIR/Applications"

rm -f "$DMG_PATH" "$SHA_PATH"
echo "[solir-dmg] Creating compressed UDZO disk image $DMG_PATH..."
hdiutil create \
  -volname "Solir ${APP_VERSION}" \
  -srcfolder "$STAGE_DIR" \
  -ov \
  -format UDZO \
  -imagekey zlib-level=9 \
  "$DMG_PATH"

if [[ "$SIGN_IDENTITY" == Developer\ ID\ Application* ]]; then
  codesign --force --timestamp --sign "$SIGN_IDENTITY" "$DMG_PATH"
  codesign --verify --verbose=2 "$DMG_PATH"
fi

if [[ "$DO_NOTARIZE" == "1" ]]; then
  if [[ -n "${SOLIR_NOTARY_PROFILE:-}" ]]; then
    echo "[solir-dmg] Submitting $DMG_PATH to Apple Notary Service (profile: $SOLIR_NOTARY_PROFILE)..."
    xcrun notarytool submit "$DMG_PATH" --keychain-profile "$SOLIR_NOTARY_PROFILE" --wait
  elif [[ -n "${APPLE_ID:-}" ]] && [[ -n "${APPLE_TEAM_ID:-}" ]] && [[ -n "${APPLE_APP_PASSWORD:-}" ]]; then
    echo "[solir-dmg] Submitting $DMG_PATH to Apple Notary Service (Apple ID credentials)..."
    xcrun notarytool submit "$DMG_PATH" \
      --apple-id "$APPLE_ID" \
      --team-id "$APPLE_TEAM_ID" \
      --password "$APPLE_APP_PASSWORD" \
      --wait
  else
    echo "[solir-dmg] ERROR: Set SOLIR_NOTARY_PROFILE or APPLE_ID + APPLE_TEAM_ID + APPLE_APP_PASSWORD for --notarize" >&2
    exit 1
  fi
  xcrun stapler staple "$DMG_PATH"
  xcrun stapler validate "$DMG_PATH"
  spctl --assess --type open --context context:primary-signature -vv "$DMG_PATH"
fi

(cd "$(dirname "$DMG_PATH")" && shasum -a 256 "$(basename "$DMG_PATH")" > "$(basename "$SHA_PATH")")
DMG_SIZE="$(du -sh "$DMG_PATH" | awk '{print $1}')"
echo "[solir-dmg] Packaged $DMG_PATH ($DMG_SIZE)"
cat "$SHA_PATH"
