//go:build windows

package retirement

import (
	"errors"
	"log/slog"
	"os"
)

func (Tree) Retire(rootPID int) Report {
	report := Report{RootPID: rootPID}
	if rootPID <= 1 {
		return report
	}
	protected := buildProtectedPIDSet(os.Getpid(), os.Getppid(), nil)
	if protected[rootPID] {
		report.SkippedSelfOrAncestor = []int{rootPID}
		return report
	}
	proc, err := os.FindProcess(rootPID)
	if err != nil {
		return report
	}
	if killErr := proc.Kill(); killErr != nil {
		if !errors.Is(killErr, os.ErrProcessDone) {
			slog.Debug("retire windows pty process failed", "pid", rootPID, "err", killErr)
		}
		return report
	}
	report.SignaledPIDs = []int{rootPID}
	report.ForceKilled = true
	return report
}

func (Tree) AnyAlive(_ []int) bool {
	return false
}
