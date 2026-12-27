#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
source scripts/stop-test-process.sh

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "CUA virtual display suite requires macOS." >&2
  exit 1
fi

command -v cua-driver >/dev/null || { echo "Missing cua-driver binary." >&2; exit 1; }
APP="$ROOT/dist/Solir.app"
for executable in Solir solird solir-speech cua-driver; do
  if [[ ! -x "$APP/Contents/MacOS/$executable" ]]; then
    echo "Missing $executable. Run SOLIR_REQUIRE_CUA_DRIVER=1 make build-macos." >&2
    exit 1
  fi
done
EXPECTED_VERSION="$(node -p 'require("./apps/desktop/src-tauri/tauri.conf.json").version')"
APP_VERSION="$(plutil -extract CFBundleShortVersionString raw "$APP/Contents/Info.plist")"
if [[ "$APP_VERSION" != "$EXPECTED_VERSION" ]]; then
  echo "Solir.app version $APP_VERSION differs from $EXPECTED_VERSION. Rebuild before desktop verification." >&2
  exit 1
fi
codesign --verify --deep --strict "$APP"

RUN_ID="$(date +%Y%m%d-%H%M%S)-$$"
EVIDENCE_DIR="$ROOT/.solir-verify-evidence/cua-$RUN_ID"
mkdir -p "$ROOT/.solir-verify-evidence"
mkdir "$EVIDENCE_DIR"
echo "Desktop test evidence: $EVIDENCE_DIR"
node tests/e2e/cua-plan.mjs start "$EVIDENCE_DIR"

RUNNER_DIR="$(mktemp -d /tmp/solir-qa.XXXXXXXX)"
chmod 700 "$RUNNER_DIR"
DISPLAY_CHECK="$RUNNER_DIR/check-display"
QA_SOCKET="$RUNNER_DIR/cua.sock"
QA_PID_FILE="$RUNNER_DIR/cua.pid"
QA_SESSION="solir-qa-$$"
QA_DISPLAY_ID=""
DAEMON_PID=""

release_registered_display() {
  local displays
  displays="$(cua-driver call --socket "$QA_SOCKET" agent_display \
    "{\"session\":\"$QA_SESSION\",\"action\":\"list\"}")" || return 1
  local active
  active="$(node -e '
    const { displays } = JSON.parse(require("fs").readFileSync(0, "utf8"));
    console.log(displays.some((d) => d.display_id === Number(process.argv[1])));
  ' "$QA_DISPLAY_ID" <<< "$displays")" || return 1
  if [[ "$active" == true ]]; then
    cua-driver call --socket "$QA_SOCKET" agent_display \
      "{\"session\":\"$QA_SESSION\",\"action\":\"remove\",\"display_id\":$QA_DISPLAY_ID}" || return 1
  fi
}

cleanup() {
  local code=$?
  local cleanup_status=0
  trap - EXIT
  trap '' HUP INT TERM
  if [[ -n "$QA_DISPLAY_ID" && -S "$QA_SOCKET" ]]; then
    release_registered_display >"$EVIDENCE_DIR/display-cleanup.log" 2>&1 || cleanup_status=1
  fi
  if [[ -n "$DAEMON_PID" ]]; then
    stop_test_process "$DAEMON_PID" || cleanup_status=1
  fi
  if [[ -n "$QA_DISPLAY_ID" ]]; then
    "$DISPLAY_CHECK" released "$QA_DISPLAY_ID" || cleanup_status=1
  fi
  rm -rf -- "$RUNNER_DIR" || cleanup_status=1
  node tests/e2e/cua-plan.mjs finish "$EVIDENCE_DIR" "$code" "$cleanup_status" || exit 1
  exit "$code"
}
trap_test_cleanup

swiftc -warnings-as-errors tests/e2e/cua-display-check.swift -o "$DISPLAY_CHECK"
"$DISPLAY_CHECK" preflight

PERM_JSON="$(cua-driver permissions status --json)"
if ! printf '%s' "$PERM_JSON" | node -e '
  const status = JSON.parse(require("fs").readFileSync(0, "utf8"));
  if (status.accessibility !== true || status.screen_recording !== true) process.exit(1);
'; then
  echo "Accessibility and Screen Recording permissions are required for the private desktop suite." >&2
  exit 1
fi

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

LEASE_REPLY="$EVIDENCE_DIR/display-lease.json"
if ! cua-driver call --socket "$QA_SOCKET" agent_display \
  "{\"session\":\"$QA_SESSION\",\"action\":\"create\",\"width\":1600,\"height\":1040}" > "$LEASE_REPLY"; then
  echo "Private display creation failed. See $LEASE_REPLY" >&2
  cat "$LEASE_REPLY" >&2
  exit 1
fi
QA_DISPLAY_ID="$(node -e '
  const lease = JSON.parse(require("fs").readFileSync(0, "utf8"));
  if (!Number.isSafeInteger(lease.display_id) || lease.display_id <= 0 || lease.error) {
    console.error("Invalid display lease", lease.error ?? lease);
    process.exit(1);
  }
  console.log(lease.display_id);
' < "$LEASE_REPLY")"
"$DISPLAY_CHECK" ready "$QA_DISPLAY_ID"

export SOLIR_QA_SOCKET="$QA_SOCKET"
export SOLIR_QA_SESSION="$QA_SESSION"
export SOLIR_QA_DISPLAY_ID="$QA_DISPLAY_ID"
export SOLIR_CUA_EVIDENCE_DIR="$EVIDENCE_DIR"

node scripts/solir-virtual-display.mjs
TMPDIR="$RUNNER_DIR" node tests/e2e/desktop-cua-suite.mjs
