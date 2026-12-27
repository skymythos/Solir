#!/usr/bin/env bash
set -euo pipefail

base=${1:-}
if [[ ! "$base" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Invalid comparison commit" >&2
  exit 1
fi
if [[ "$base" =~ ^0+$ ]] || git cat-file -e "$base^{commit}" 2>/dev/null; then
  exit 0
fi

git fetch --no-tags --no-write-fetch-head --no-recurse-submodules origin "$base"
git cat-file -e "$base^{commit}"
