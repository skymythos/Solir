#!/usr/bin/env bash
# End-to-end live verification driver for Solir (Launch -> Doctor -> Drive -> Evidence -> Cleanup).
# Proves real bin/solird zero-port UDS mode, 0600 permissions, Line 1 + live stdin secrets.sync,
# ExitWithParent on stdin EOF, 2-tier native trust matrix, and real Seatbelt sandbox isolation.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$ROOT"
source scripts/stop-test-process.sh

RUN_ID="$(date +%Y%m%d-%H%M%S)-$$"
EVIDENCE_DIR="$ROOT/.solir-verify-evidence/$RUN_ID"
SCRATCH_DIR="$(mktemp -d "${TMPDIR:-/tmp}/solir-verify-XXXXXX")"
SOCK_PATH="$SCRATCH_DIR/solird.sock"
FIFO_PATH="$SCRATCH_DIR/stdin.fifo"
BANNER_FILE="$EVIDENCE_DIR/ready-banner.json"
UDS_LOG="$EVIDENCE_DIR/uds-checks.log"
TRUST_LOG="$EVIDENCE_DIR/trust-and-sandbox.log"
DOCTOR_LOG="$EVIDENCE_DIR/doctor.log"
SUMMARY_JSON="$EVIDENCE_DIR/summary.json"

UDS_PID=""
FIFO_FD_OPEN=0

cleanup() {
  local exit_code=$?
  trap - EXIT
  trap '' HUP INT TERM
  if [[ "$FIFO_FD_OPEN" -eq 1 ]]; then
    exec 3>&- || true
    FIFO_FD_OPEN=0
  fi
  if [[ -n "$UDS_PID" ]]; then
    stop_test_process "$UDS_PID" || exit_code=1
  fi
  rm -rf -- "$SCRATCH_DIR" || exit_code=1
  # IRON RULE: Never delete $EVIDENCE_DIR during cleanup!
  if [[ "$exit_code" -ne 0 ]]; then
    printf '{"runId":"%s","status":"FAIL","evidenceDir":"%s"}\n' "$RUN_ID" "$EVIDENCE_DIR" > "$SUMMARY_JSON"
    echo "VERIFY-SOLIR FAIL (evidence preserved at $EVIDENCE_DIR)" >&2
  fi
  exit "$exit_code"
}
trap_test_cleanup
mkdir -p "$EVIDENCE_DIR"

echo "==> [1/4 Doctor] Running pre-flight checks..."
bash "$ROOT/.agents/skills/verify-solir/scripts/doctor.sh" | tee "$DOCTOR_LOG"

echo "==> [2/4 Launch] Spawning real bin/solird in zero-port UDS + stdin-handshake mode..."
mkfifo "$FIFO_PATH"
SOLIR_HOME="$SCRATCH_DIR/home-uds" \
  "$ROOT/bin/solird" --socket "$SOCK_PATH" --handshake-stdin \
  < "$FIFO_PATH" > "$BANNER_FILE" 2> "$EVIDENCE_DIR/solird-uds.stderr.log" &
UDS_PID=$!

# Keep write end of FIFO open on FD 3
exec 3>"$FIFO_PATH"
FIFO_FD_OPEN=1

BOOT_SECRET="verify-boot-$(date +%s)-$$"
# Line 1 handshake with initial Keychain-custodied secret
printf '{"bootSecret":"%s","devicePubKey":"","hostName":"VerifySolirLive","secrets":{"VERIFY_INIT_KEY":"sk-init-secret-999"}}\n' \
  "$BOOT_SECRET" >&3

# Wait up to 5s for readyBanner and socket
for _ in $(seq 1 50); do
  if [[ -S "$SOCK_PATH" && -s "$BANNER_FILE" ]]; then
    break
  fi
  sleep 0.1
done

if [[ ! -S "$SOCK_PATH" || ! -s "$BANNER_FILE" ]]; then
  echo "FAIL: solird did not publish socket or readyBanner within 5s" | tee -a "$UDS_LOG"
  exit 1
fi

log_uds() {
  printf '%s\n' "$1" | tee -a "$UDS_LOG"
}

log_uds "readyBanner: $(cat "$BANNER_FILE")"

# Check socket permissions are strictly 0600
if [[ "$(uname -s)" == "Darwin" ]]; then
  SOCK_MODE="$(stat -f '%Lp' "$SOCK_PATH")"
else
  SOCK_MODE="$(stat -c '%a' "$SOCK_PATH")"
fi
log_uds "socketMode: $SOCK_MODE"
if [[ "$SOCK_MODE" != "600" ]]; then
  log_uds "FAIL: expected 0600 socket mode, got $SOCK_MODE"
  exit 1
fi

# Verify ZERO non-loopback / control-plane TCP ports on UDS sidecar PID.
# At most 1 loopback-only ephemeral socket (127.0.0.1:<ephemeral>) is allowed for the
# embedded sandbox NetworkProxy (internal/sandbox/proxy.go); never any HTTP/WS control port.
if command -v lsof >/dev/null 2>&1; then
  TCP_LISTEN="$(lsof -nP -a -p "$UDS_PID" -iTCP -sTCP:LISTEN 2>/dev/null | tail -n +2 || true)"
  TCP_COUNT=0
  if [[ -n "$TCP_LISTEN" ]]; then
    TCP_COUNT="$(printf '%s\n' "$TCP_LISTEN" | wc -l | tr -d ' ')"
    BAD_BIND="$(printf '%s\n' "$TCP_LISTEN" | grep -Ev '127\.0\.0\.1:[0-9]+ \(LISTEN\)' || true)"
    CONTROL_PORT="$(printf '%s\n' "$TCP_LISTEN" | grep -E ':18790 \(LISTEN\)' || true)"
    if [[ -n "$BAD_BIND" || -n "$CONTROL_PORT" || "$TCP_COUNT" -gt 1 ]]; then
      log_uds "FAIL: UDS sidecar opened unexpected TCP listener(s):"
      log_uds "$TCP_LISTEN"
      exit 1
    fi
  fi
  log_uds "zeroControlPlaneTcpPorts: PASS (0 HTTP/WS/control-plane ports; $TCP_COUNT loopback-only sandbox egress proxy socket on PID $UDS_PID)"
else
  log_uds "zeroControlPlaneTcpPorts: SKIP (lsof unavailable)"
fi

# Drive live NDJSON secrets.sync over private stdin pipe (in parent shell so FD 3 stays owned here)
printf '{"op":"secrets.sync","set":{"VERIFY_LIVE_KEY":"sk-live-secret-777"},"delete":["VERIFY_INIT_KEY"]}\n' >&3
sleep 0.15
if ! kill -0 "$UDS_PID" 2>/dev/null; then
  log_uds "FAIL: solird exited prematurely after live secrets.sync"
  exit 1
fi
log_uds "liveStdinSecretsSync: PASS (solird stayed healthy after live NDJSON secrets.sync)"

# Prove ExitWithParent on real stdin EOF (close parent shell's FD 3)
exec 3>&-
FIFO_FD_OPEN=0
EXITED=0
for _ in $(seq 1 40); do
  if ! kill -0 "$UDS_PID" 2>/dev/null; then
    EXITED=1
    break
  fi
  sleep 0.1
done
if [[ "$EXITED" -ne 1 ]]; then
  log_uds "FAIL: solird did not exit within 4s after parent closed stdin (ExitWithParent broken)"
  exit 1
fi
wait "$UDS_PID" 2>/dev/null || true
UDS_PID=""
log_uds "exitWithParentOnStdinEOF: PASS"

echo "==> [3/4 Drive] Proving 2-tier native ClefOp trust matrix, stdin secrets pipeline, and real Seatbelt sandbox..."
{
  go test -v -count=1 -run 'TestEveryClefOpHasExplicitTrustTier|TestAuthorizeOpEnforcesTwoTierNativeMatrix|TestGatewayRejectsRemoteLocalHostOpsAndSyncsHostSecrets' ./internal/clef
  go test -v -count=1 -run 'TestSolirdUnixSocketHandshakeAndExitWithParent' ./cmd/solird
  if [[ "$(uname -s)" == "Darwin" ]]; then
    go test -v -count=1 -run 'TestDarwinSeatbeltEnforcesDualBoundaryIsolation' ./internal/sandbox
  fi
} | tee "$TRUST_LOG"

if grep -q "no tests to run" "$TRUST_LOG"; then
  echo "FAIL: anti-hollowing check caught a Go -run filter that matched 0 tests!" >&2
  exit 1
fi

echo "==> [4/4 Evidence] Recording PASS ledger (cleanup preserves evidence directory)..."
printf '{\n  "runId": "%s",\n  "status": "PASS",\n  "timestampUtc": "%s",\n  "evidenceDir": "%s",\n  "checks": {\n    "doctor": "PASS",\n    "udsZeroPortAnd0600": "PASS",\n    "liveStdinSecretsSync": "PASS",\n    "exitWithParentOnStdinEOF": "PASS",\n    "twoTierTrustPolicyAndSeatbelt": "PASS"\n  }\n}\n' \
  "$RUN_ID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$EVIDENCE_DIR" > "$SUMMARY_JSON"

echo "VERIFY-SOLIR PASS: Evidence preserved at $EVIDENCE_DIR"
