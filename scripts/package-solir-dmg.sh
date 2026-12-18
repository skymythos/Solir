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

detect_signing_identity() {
  local identities
  identities="$(security find-identity -v -p codesigning 2>/dev/null || true)"
  local dev_id
  dev_id="$(printf '%s\n' "$identities" | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' | head -n 1)"
  if [[ -n "$dev_id" ]]; then
    printf '%s' "$dev_id"
    return
  fi
  printf '%s' "-"
}

if [[ -z "$SIGN_IDENTITY" ]]; then
  SIGN_IDENTITY="$(detect_signing_identity)"
  if [[ "$SIGN_IDENTITY" == "-" ]]; then
    echo "[solir-dmg] No 'Developer ID Application' certificate found; using ad-hoc signing for local builds."
    echo "[solir-dmg] For public macOS Gatekeeper distribution, install a 'Developer ID Application' cert and pass --notarize."
  fi
fi

if [[ "$DO_NOTARIZE" == "1" ]] && [[ "$SIGN_IDENTITY" != Developer\ ID\ Application* ]]; then
  echo "[solir-dmg] ERROR: --notarize requires a 'Developer ID Application' signing identity (detected: $SIGN_IDENTITY)" >&2
  exit 1
fi

if [[ -n "${SOLIR_APP_VERSION:-}" ]]; then
  APP_VERSION="${SOLIR_APP_VERSION#v}"
else
  APP_VERSION="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT_DIR/apps/electron/package.json" | head -n 1)"
  APP_VERSION="${APP_VERSION:-1.0.0}"
fi
ARCH="$(normalize_arch "${ARCH_INPUT:-${SOLIR_ARCH:-$(uname -m)}}")"
DMG_PATH="$ROOT_DIR/dist/Solir-${APP_VERSION}-${ARCH}.dmg"
SHA_PATH="${DMG_PATH}.sha256"

echo "[solir-dmg] Building and signing Solir-Electron.app ($ARCH, identity: $SIGN_IDENTITY)..."
SOLIR_ARCH="$ARCH" SOLIR_APP_VERSION="$APP_VERSION" SOLIR_CODESIGN_IDENTITY="$SIGN_IDENTITY" bash "$ROOT_DIR/scripts/build-solir-electron-app.sh"

STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/solir-dmg-stage.XXXXXX")"
cleanup_stage() {
  rm -rf "$STAGE_DIR"
}
trap cleanup_stage EXIT

ditto "$ROOT_DIR/dist/Solir-Electron.app" "$STAGE_DIR/Solir.app"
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
