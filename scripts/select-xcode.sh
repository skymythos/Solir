#!/usr/bin/env bash
set -euo pipefail

for developer in "$(xcode-select -p)" /Applications/Xcode*.app/Contents/Developer; do
  [[ -d "$developer" && "$developer" == */Xcode*.app/Contents/Developer ]] || continue
  export DEVELOPER_DIR="$developer"
  sdk="$(xcrun --sdk macosx --show-sdk-version 2>/dev/null)" || continue
  [[ "${sdk%%.*}" -ge 26 ]] || continue
  xcodebuild -version
  echo "macOS SDK $sdk"
  echo "DEVELOPER_DIR=$developer" >> "$GITHUB_ENV"
  exit 0
done
echo "Xcode with macOS SDK 26 or newer is required." >&2
exit 1
