//go:build !windows

package sandbox

import (
	"log/slog"
	"os/exec"
	"strconv"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox/internal/retirement"
)

func ptyProcessTree() retirement.Tree {
	return retirement.Tree{Snapshot: snapshotUnixProcessTable, ParentPID: lookupParentPIDUnix}
}

func snapshotUnixProcessTable() []retirement.Entry {
	out, err := exec.Command("ps", "-eo", "pid=,ppid=,pgid=,stat=").Output()
	if err != nil {
		slog.Debug("snapshot process table failed", "err", err)
		return nil
	}
	return retirement.Parse(string(out))
}

func lookupParentPIDUnix(pid int) (int, bool) {
	if pid <= 1 {
		return 0, false
	}
	out, err := exec.Command("ps", "-o", "ppid=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return 0, false
	}
	ppid, err := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil || ppid <= 0 {
		return 0, false
	}
	return ppid, true
}
