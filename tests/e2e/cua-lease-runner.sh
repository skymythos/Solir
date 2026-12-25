#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
source scripts/stop-test-process.sh

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "CUA virtual display suite requires macOS." >&2
  exit 1
fi

command -v cua-driver >/dev/null || { echo "Missing cua-driver binary." >&2; exit 1; }
[[ -x "$ROOT/dist/Solir.app/Contents/MacOS/Solir" ]] || { echo "Build dist/Solir.app first (make build-macos)." >&2; exit 1; }

PERM_JSON="$(cua-driver permissions status --json)"
ACCESS_OK="$(printf '%s' "$PERM_JSON" | node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(d.accessibility===true ? "1" : "0");')"
if [[ "$ACCESS_OK" != "1" ]]; then
  echo "Accessibility permission is required for cua-driver. Run: cua-driver permissions grant" >&2
  exit 1
fi

RUN_ID="$(date +%Y%m%d-%H%M%S)-$$"
EVIDENCE_DIR="$ROOT/.solir-verify-evidence/cua-$RUN_ID"
mkdir -p "$EVIDENCE_DIR"

RUNNER_DIR="$(mktemp -d "${TMPDIR:-/tmp}/solir-qa-runner.XXXXXXXX")"
chmod 700 "$RUNNER_DIR"
QA_SOCKET="$RUNNER_DIR/cua.sock"
QA_PID_FILE="$RUNNER_DIR/cua.pid"
QA_SESSION="solir-qa-$$"
QA_DISPLAY_ID=""
DAEMON_PID=""

cleanup() {
  local code=$?
  trap - EXIT
  trap '' HUP INT TERM
  if [[ -n "$QA_DISPLAY_ID" && -S "$QA_SOCKET" ]]; then
    cua-driver call --socket "$QA_SOCKET" agent_display \
      "{\"session\":\"$QA_SESSION\",\"action\":\"remove\",\"display_id\":$QA_DISPLAY_ID}" >/dev/null 2>&1 || true
  fi
  if [[ -n "$DAEMON_PID" ]]; then
    stop_test_process "$DAEMON_PID" || code=1
  fi
  rm -rf -- "$RUNNER_DIR" || code=1
  exit "$code"
}
trap_test_cleanup

cua-driver serve \
  --socket "$QA_SOCKET" \
  --pid-file "$QA_PID_FILE" \
  --no-overlay \
  --no-automation-prompts \
  --no-permissions-gate \
  >"$EVIDENCE_DIR/cua-daemon.log" 2>&1 &
DAEMON_PID=$!

READY=0
for _ in $(seq 1 80); do
  if ! kill -0 "$DAEMON_PID" 2>/dev/null; then
    cat "$EVIDENCE_DIR/cua-daemon.log" >&2
    exit 1
  fi
  if [[ -S "$QA_SOCKET" ]] && cua-driver call --socket "$QA_SOCKET" agent_display "{\"session\":\"$QA_SESSION\",\"action\":\"list\"}" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.1
done
if [[ "$READY" != "1" ]]; then
  echo "Private cua-driver daemon did not become ready." >&2
  cat "$EVIDENCE_DIR/cua-daemon.log" >&2
  exit 1
fi

CREATE_REPLY="$(cua-driver call --socket "$QA_SOCKET" agent_display "{\"session\":\"$QA_SESSION\",\"action\":\"create\",\"width\":1600,\"height\":1040}")"
QA_DISPLAY_ID="$(printf '%s' "$CREATE_REPLY" | node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")); if(!Number.isSafeInteger(d.display_id)||d.display_id<=0) process.exit(1); console.log(d.display_id);')"
sleep 0.5

export SOLIR_QA_SOCKET="$QA_SOCKET"
export SOLIR_QA_SESSION="$QA_SESSION"
export SOLIR_QA_DISPLAY_ID="$QA_DISPLAY_ID"
export SOLIR_CUA_EVIDENCE_DIR="$EVIDENCE_DIR"

node scripts/solir-virtual-display.mjs
node tests/e2e/desktop-cua-suite.mjs
echo "CUA-REGRESSION OK: Evidence preserved at $EVIDENCE_DIR"
