stop_test_process() {
  local pid="$1" attempt
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  if kill -0 "$pid" 2>/dev/null; then
    kill -TERM "$pid" 2>/dev/null || true
    for attempt in {1..40}; do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.05
    done
    if kill -0 "$pid" 2>/dev/null; then
      kill -KILL "$pid" 2>/dev/null || true
      for attempt in {1..20}; do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.05
      done
      if kill -0 "$pid" 2>/dev/null; then
        printf 'Test process %s did not exit\n' "$pid" >&2
        return 1
      fi
    fi
  fi
  wait "$pid" 2>/dev/null || true
}

trap_test_cleanup() {
  trap cleanup EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
}
