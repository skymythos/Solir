#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

MODE="${1:---all}"
START_TS="$(date +%s)"

run_headless() {
  bash scripts/run-e2e.sh
  bash .agents/skills/verify-solir/scripts/prove-solird-live.sh
}

run_cua() {
  bash tests/e2e/cua-lease-runner.sh
}

case "$MODE" in
  --all)
    run_headless
    run_cua
    ;;
  --headless-only)
    run_headless
    ;;
  --cua-only)
    run_cua
    ;;
  *)
    echo "Usage: $0 [--all|--headless-only|--cua-only]" >&2
    exit 2
    ;;
esac

ELAPSED="$(( $(date +%s) - START_TS ))"
echo "LOCAL-REGRESSION OK ($MODE) in ${ELAPSED}s"
