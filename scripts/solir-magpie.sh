#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PATH"
export SOLIR_MAGPIE_MODEL="${SOLIR_MAGPIE_MODEL:-codex/gpt-6.2-sol}"
export SOLIR_CLAUDE_BIN="$(realpath "$(command -v claude)")"
export SOLIR_CODEX_BIN="$(realpath "$(command -v codex)")"
if command -v agy >/dev/null; then
  export SOLIR_AGY_BIN="$(realpath "$(command -v agy)")"
fi
gateway="$(command -v magpie)"
auth_file="${CODEX_HOME:-$HOME/.codex}/auth.json"
if [[ ! -r "$auth_file" || ! -x "$SOLIR_CLAUDE_BIN" || ! -x "$SOLIR_CODEX_BIN" ]]; then
  echo "Install Claude Code and Codex, then sign in with codex login." >&2
  exit 1
fi
desktop="$PWD/dist/Solir.app/Contents/MacOS/Solir"
export SOLIRD_BIN="${desktop%/*}/solird"
if [[ "$(uname -s)" != Darwin ]]; then
  make build
  pnpm --filter @solir/canvas build:embed
  cargo build --locked -p solir-desktop-shell
  desktop="${CARGO_TARGET_DIR:-$PWD/target}/debug/Solir"
  export SOLIRD_BIN="$PWD/bin/solird"
elif [[ ! -x "$desktop" || ! -x "$SOLIRD_BIN" ]]; then
  make build-macos
fi
if lsof -nP -iTCP:3425 -sTCP:LISTEN -t >/dev/null; then
  echo "Port 3425 is already in use. Stop the existing gateway first." >&2
  exit 1
fi
gateway_home="$(mktemp -d "${TMPDIR:-/tmp}/solir-magpie.XXXXXXXX")"
gateway_pid=""
quality_dir=""
stop_gateway() {
  if [[ -n "$quality_dir" ]]; then
    unlink "$quality_dir/gate.sock" 2>/dev/null || true
    rmdir "$quality_dir" 2>/dev/null || true
  fi
  if [[ -n "$gateway_pid" ]]; then
    kill "$gateway_pid" 2>/dev/null || true
    wait "$gateway_pid" 2>/dev/null || true
  fi
  rm -rf -- "$gateway_home"
}
trap stop_gateway EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
(
  export HOME="$gateway_home" MAGPIE_ADDR=127.0.0.1:3425
  unset MAGPIE_NO_ACCOUNTS CODEX_HOME XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_CACHE_HOME
  "$gateway" accounts import codex "$auth_file" --access-only --yes >/dev/null
  exec "$gateway" serve
) >"$gateway_home/solir.log" 2>&1 &
gateway_pid=$!
if [[ -z "${SOLIR_QUALITY_SOCKET:-}" && "$(uname -s)" == "Darwin" ]]; then
  quality_dir="$(mktemp -d /private/tmp/solir-gate.XXXXXXXX)"
  export SOLIR_QUALITY_SOCKET="$quality_dir/gate.sock"
  python3 scripts/solir-quality.py "$SOLIR_QUALITY_SOCKET" &
  quality_pid=$!
  for ((attempt=0;attempt<100;attempt++)); do
    if [[ -S "$SOLIR_QUALITY_SOCKET" ]]; then break; fi
    if ! kill -0 "$quality_pid" 2>/dev/null; then break; fi
    sleep 0.05
  done
  if [[ ! -S "$SOLIR_QUALITY_SOCKET" ]]; then
    echo "Local quality gate unavailable" >&2
    exit 1
  fi
fi
for ((attempt=0;attempt<100;attempt++)); do
  if ! kill -0 "$gateway_pid" 2>/dev/null; then break; fi
  if curl --noproxy '*' -fsS --max-time 1 http://127.0.0.1:3425/v1/models -H 'Authorization: Bearer magpie' >/dev/null 2>&1 && lsof -nP -a -p "$gateway_pid" -iTCP:3425 -sTCP:LISTEN -t >/dev/null; then
    "$desktop" "$@"
    exit 0
  fi
  sleep 0.2
done
echo "Magpie did not start. Check the Codex login and local gateway configuration." >&2
exit 1
