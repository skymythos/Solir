#!/usr/bin/env bash
set -euo pipefail

base=${1:?Missing comparison commit}
bash "$(dirname "$0")/workflow-ensure-base.sh" "$base"
if [[ ! "$base" =~ ^0+$ ]]; then
  printf '%s\n' "$base"
  exit 0
fi

default=${2:?Missing default branch}
if [[ "${GITHUB_REF:-}" != "refs/heads/$default" ]] && common=$(git merge-base HEAD "refs/remotes/origin/$default"); then
  printf '%s\n' "$common"
  exit 0
fi
git mktree </dev/null
