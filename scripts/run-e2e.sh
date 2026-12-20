#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

export SOLIR_HOME
SOLIR_HOME="$(mktemp -d /tmp/solir-cli.XXXXXXXX)"
log="$SOLIR_HOME/solird.log"
socket="$SOLIR_HOME/run/solird.sock"
daemon_pid=""

cleanup() {
  if [[ -n "$daemon_pid" ]]; then
    kill "$daemon_pid" 2>/dev/null || true
    wait "$daemon_pid" || true
  fi
  rm -rf -- "$SOLIR_HOME"
}
trap cleanup EXIT

bin/solird --socket "$socket" > "$log" 2>&1 &
daemon_pid=$!
for _ in {1..80}; do
  [[ ! -S "$socket" ]] || break
  kill -0 "$daemon_pid" 2>/dev/null || break
  sleep 0.1
done
if [[ ! -S "$socket" ]]; then
  cat "$log" >&2
  exit 1
fi

bin/slr status
bin/slr projects
bin/slr sessions
echo "E2E OK: slr connected to standalone solird over UDS."
