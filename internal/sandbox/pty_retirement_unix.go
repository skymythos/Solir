//go:build !windows

package sandbox

import (
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func retireProcessTree(rootPID int, grace time.Duration) RetirementReport {
	report := RetirementReport{RootPID: rootPID}
	if rootPID <= 1 {
		return report
	}
	protected := buildProtectedPIDSet(os.Getpid(), os.Getppid(), lookupParentPIDUnix)
	if protected[rootPID] {
		report.SkippedSelfOrAncestor = []int{rootPID}
		return report
	}
	entries := snapshotUnixProcessTable()
	protectedPGIDs := buildProtectedPGIDSet(syscall.Getpgrp(), protected, entries)
	targets, skipped, safePGID := resolveUnixRetirementTargets(rootPID, entries, protected, protectedPGIDs)
	report.SkippedSelfOrAncestor = skipped
	signaled := sendSignalToUnixTree(safePGID, targets, syscall.SIGTERM)
	if grace <= 0 {
		grace = defaultPTYRetirementGrace
	}
	waitUnixTargetsExit(targets, grace)

	survivors, moreSkipped := collectUnixSurvivors(rootPID, targets, protected, protectedPGIDs)
	report.SkippedSelfOrAncestor = sortedUniquePIDs(append(report.SkippedSelfOrAncestor, moreSkipped...))
	if len(survivors) > 0 {
		report.ForceKilled = true
		killed := sendSignalToUnixTree(safePGID, survivors, syscall.SIGKILL)
		signaled = append(signaled, killed...)
	}
	report.SignaledPIDs = sortedUniquePIDs(signaled)
	return report
}

func resolveUnixRetirementTargets(rootPID int, entries []procTableEntry, protected, protectedPGIDs map[int]bool) ([]int, []int, int) {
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

func waitUnixTargetsExit(targets []int, grace time.Duration) {
	if len(targets) == 0 || !anyRetirementTargetAlive(targets) {
		return
	}
	timer := time.NewTimer(grace)
	defer timer.Stop()
	ticker := time.NewTicker(ptyRetirementPollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-timer.C:
			return
		case <-ticker.C:
			if !anyRetirementTargetAlive(targets) {
				return
			}
		}
	}
}

func anyRetirementTargetAlive(targets []int) bool {
	var maybeAlive []int
	for _, pid := range targets {
		if isRetirementPIDAlive(pid) {
			maybeAlive = append(maybeAlive, pid)
		}
	}
	if len(maybeAlive) == 0 {
		return false
	}
	stateByPID := indexProcStates(snapshotUnixProcessTable())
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

func collectUnixSurvivors(rootPID int, priorTargets []int, protected, protectedPGIDs map[int]bool) ([]int, []int) {
	entries := snapshotUnixProcessTable()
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

func indexProcStates(entries []procTableEntry) map[int]string {
	out := make(map[int]string, len(entries))
	for _, e := range entries {
		out[e.pid] = e.state
	}
	return out
}

func snapshotUnixProcessTable() []procTableEntry {
	out, err := exec.Command("ps", "-eo", "pid=,ppid=,pgid=,stat=").Output()
	if err != nil {
		slog.Debug("snapshot process table failed", "err", err)
		return nil
	}
	return parseProcessTable(string(out))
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
