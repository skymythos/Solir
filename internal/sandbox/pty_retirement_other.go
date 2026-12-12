//go:build windows

package sandbox

import (
	"errors"
	"log/slog"
	"os"
	"time"
)

func retireProcessTree(rootPID int, _ time.Duration) RetirementReport {
	report := RetirementReport{RootPID: rootPID}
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

func isRetirementPIDAlive(_ int) bool {
	return false
}

func anyRetirementTargetAlive(_ []int) bool {
	return false
}
