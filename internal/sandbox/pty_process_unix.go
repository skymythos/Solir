//go:build !windows

package sandbox

import (
	"log/slog"
	"syscall"
)

func killProcessGroup(pid int) {
	if pid <= 0 {
		return
	}
	if err := syscall.Kill(-pid, syscall.SIGKILL); err != nil && err != syscall.ESRCH {
		slog.Debug("kill pty process group", "pid", pid, "err", err)
	}
}
