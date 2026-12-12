//go:build windows

package daemon

import (
	"log/slog"
	"os"
)

const openLockNoFollowFlag = 0

func processStartTimeUnixNano(pid int) (int64, bool) {
	if pid == os.Getpid() {
		return currentProcessIncarnationNano, true
	}
	return 0, false
}

func processAliveAndMatches(pid int, expectedStartUnixNano int64) bool {
	if pid <= 0 {
		return false
	}
	if pid == os.Getpid() {
		return expectedStartUnixNano == 0 || expectedStartUnixNano == currentProcessIncarnationNano
	}
	proc, err := os.FindProcess(pid)
	if err != nil {
		return false
	}
	if relErr := proc.Release(); relErr != nil {
		slog.Debug("release windows process handle", "pid", pid, "err", relErr)
	}
	return true
}
