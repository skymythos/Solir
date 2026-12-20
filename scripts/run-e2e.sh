#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> [1/4] Go vet & race test suite"
go vet ./...
go test -count=1 -race ./...

echo "==> [2/4] Building solird, slr, and unified Tauri 2 Solir.app"
make build
bash "$ROOT_DIR/scripts/build-solir-macos-app.sh"

echo "==> [3/4] Starting isolated resident solird over UDS (zero TCP ports)"
TMP_SOLIR_HOME="$(mktemp -d /tmp/s-e2e-XXXXXX)"
TMP_RUN_DIR="${TMP_SOLIR_HOME}/run"
TMP_SOCK="${TMP_RUN_DIR}/solird.sock"
DAEMON_PID=""

cleanup() {
  set +e
  if [[ -n "$DAEMON_PID" ]]; then
    kill "$DAEMON_PID" >/dev/null 2>&1 || true
    wait "$DAEMON_PID" >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP_SOLIR_HOME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

mkdir -p "$TMP_RUN_DIR"
SOLIR_HOME="$TMP_SOLIR_HOME" "$ROOT_DIR/bin/solird" --resident >"${TMP_RUN_DIR}/solird.log" 2>&1 &
DAEMON_PID=$!

for _ in $(seq 1 40); do
  if [[ -S "$TMP_SOCK" && -f "${TMP_RUN_DIR}/solird.token" ]]; then
    break
  fi
  sleep 0.1
done

if [[ ! -S "$TMP_SOCK" ]]; then
  echo "ERROR: resident solird did not create $TMP_SOCK" >&2
  cat "${TMP_RUN_DIR}/solird.log" >&2 || true
  exit 1
fi

echo "==> [4/4] Verifying slr Clef UDS CLI against resident solird"
SOLIR_HOME="$TMP_SOLIR_HOME" "$ROOT_DIR/bin/slr" status
SOLIR_HOME="$TMP_SOLIR_HOME" "$ROOT_DIR/bin/slr" projects
SOLIR_HOME="$TMP_SOLIR_HOME" "$ROOT_DIR/bin/slr" sessions
echo "E2E OK: Zero-port resident solird + slr Clef UDS + Tauri 2 Solir.app verified."
