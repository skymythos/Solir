//go:build !windows

package retirement

import (
	"errors"
	"log/slog"
	"os"
	"syscall"
	"time"
)

func (tree Tree) Retire(rootPID int) Report {
	report := Report{RootPID: rootPID}
	if rootPID <= 1 {
		return report
	}
	protected := buildProtectedPIDSet(os.Getpid(), os.Getppid(), tree.ParentPID)
	if protected[rootPID] {
		report.SkippedSelfOrAncestor = []int{rootPID}
		return report
	}
	entries := tree.Snapshot()
	protectedPGIDs := buildProtectedPGIDSet(syscall.Getpgrp(), protected, entries)
	targets, skipped, safePGID := resolveUnixRetirementTargets(rootPID, entries, protected, protectedPGIDs)
	report.SkippedSelfOrAncestor = skipped
	signaled := sendSignalToUnixTree(safePGID, targets, syscall.SIGTERM)
	tree.waitUnixTargetsExit(targets)

	survivors, moreSkipped := tree.collectUnixSurvivors(rootPID, targets, protected, protectedPGIDs)
	report.SkippedSelfOrAncestor = sortedUniquePIDs(append(report.SkippedSelfOrAncestor, moreSkipped...))
	if len(survivors) > 0 {
		report.ForceKilled = true
		killed := sendSignalToUnixTree(safePGID, survivors, syscall.SIGKILL)
		signaled = append(signaled, killed...)
	}
	report.SignaledPIDs = sortedUniquePIDs(signaled)
	return report
}

func resolveUnixRetirementTargets(rootPID int, entries []Entry, protected, protectedPGIDs map[int]bool) ([]int, []int, int) {
	descendants, rootPGID := collectDescendantPIDs(rootPID, entries)
	safePGID := 0
	if rootPGID > 1 && !protectedPGIDs[rootPGID] {
		safePGID = rootPGID
	}
	seen := make(map[int]bool, len(descendants))
	for _, pid := range descendants {
		seen[pid] = true
	}
	if safePGID > 1 {
		descendants = append(descendants, collectSafeGroupMembers(safePGID, entries, seen)...)
	}
	safeTargets, skipped := partitionRetirementTargets(descendants, protected)
	return safeTargets, skipped, safePGID
}

func sendSignalToUnixTree(safePGID int, targets []int, sig syscall.Signal) []int {
	var signaled []int
	groupSignaled := false
	if safePGID > 1 && safePGID != syscall.Getpgrp() {
		err := syscall.Kill(-safePGID, sig)
		if err == nil {
			groupSignaled = true
		}
		if err != nil && !errors.Is(err, syscall.ESRCH) {
			slog.Debug("signal process group failed", "pgid", safePGID, "signal", sig.String(), "err", err)
		}
	}
	for _, pid := range targets {
		if pid <= 1 {
			continue
		}
		err := syscall.Kill(pid, sig)
		if err == nil {
			signaled = append(signaled, pid)
			continue
		}
		if groupSignaled && errors.Is(err, syscall.ESRCH) {
			signaled = append(signaled, pid)
			continue
		}
		if !errors.Is(err, syscall.ESRCH) {
			slog.Debug("signal process failed", "pid", pid, "signal", sig.String(), "err", err)
		}
	}
	return signaled
}

func (tree Tree) waitUnixTargetsExit(targets []int) {
	if len(targets) == 0 || !tree.AnyAlive(targets) {
		return
	}
	timer := time.NewTimer(gracePeriod)
	defer timer.Stop()
	ticker := time.NewTicker(pollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-timer.C:
			return
		case <-ticker.C:
			if !tree.AnyAlive(targets) {
				return
			}
		}
	}
}

func (tree Tree) AnyAlive(targets []int) bool {
	var maybeAlive []int
	for _, pid := range targets {
		if isRetirementPIDAlive(pid) {
			maybeAlive = append(maybeAlive, pid)
		}
	}
	if len(maybeAlive) == 0 {
		return false
	}
	stateByPID := indexProcStates(tree.Snapshot())
	for _, pid := range maybeAlive {
		state, exists := stateByPID[pid]
		if !exists {
			continue
		}
		if !isZombieProcState(state) {
			return true
		}
	}
	return false
}

func (tree Tree) collectUnixSurvivors(rootPID int, priorTargets []int, protected, protectedPGIDs map[int]bool) ([]int, []int) {
	entries := tree.Snapshot()
	stateByPID := indexProcStates(entries)
	freshTargets, skipped, _ := resolveUnixRetirementTargets(rootPID, entries, protected, protectedPGIDs)
	combined := sortedUniquePIDs(append(append([]int(nil), priorTargets...), freshTargets...))
	var survivors []int
	for _, pid := range combined {
		if pid <= 1 || protected[pid] {
			continue
		}
		if !isRetirementPIDAlive(pid) {
			continue
		}
		if state, ok := stateByPID[pid]; ok && isZombieProcState(state) {
			continue
		}
		survivors = append(survivors, pid)
	}
	return survivors, skipped
}

func isRetirementPIDAlive(pid int) bool {
	if pid <= 1 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

func indexProcStates(entries []Entry) map[int]string {
	out := make(map[int]string, len(entries))
	for _, e := range entries {
		out[e.pid] = e.state
	}
	return out
}
