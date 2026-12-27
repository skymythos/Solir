package retirement

import (
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	minProcessFields   = 3
	processStateFields = 4
)

const (
	gracePeriod          = 150 * time.Millisecond
	pollInterval         = 15 * time.Millisecond
	maxAncestorWalkDepth = 64
)

type Tree struct {
	Snapshot  func() []Entry
	ParentPID func(int) (int, bool)
}

type Report struct {
	RootPID               int
	SignaledPIDs          []int
	SkippedSelfOrAncestor []int
	ForceKilled           bool
}

type Entry struct {
	pid   int
	ppid  int
	pgid  int
	state string
}

func buildProtectedPIDSet(selfPID, parentPID int, lookupPPID func(int) (int, bool)) map[int]bool {
	protected := make(map[int]bool)
	if selfPID > 0 {
		protected[selfPID] = true
	}
	cur := parentPID
	for step := 0; step < maxAncestorWalkDepth && cur > 1; step++ {
		if protected[cur] {
			break
		}
		protected[cur] = true
		if lookupPPID == nil {
			break
		}
		next, ok := lookupPPID(cur)
		if !ok || next <= 1 {
			break
		}
		cur = next
	}
	return protected
}

func buildProtectedPGIDSet(selfPGID int, protectedPIDs map[int]bool, entries []Entry) map[int]bool {
	out := make(map[int]bool)
	if selfPGID > 0 {
		out[selfPGID] = true
	}
	for pid := range protectedPIDs {
		if pid > 0 {
			out[pid] = true
		}
	}
	for _, e := range entries {
		if protectedPIDs[e.pid] && e.pgid > 0 {
			out[e.pgid] = true
		}
	}
	return out
}

func Parse(raw string) []Entry {
	lines := strings.Split(raw, "\n")
	out := make([]Entry, 0, len(lines))
	for _, line := range lines {
		entry, ok := parseProcessTableLine(line)
		if ok {
			out = append(out, entry)
		}
	}
	return out
}

func parseProcessTableLine(line string) (Entry, bool) {
	fields := strings.Fields(line)
	if len(fields) < minProcessFields {
		return Entry{}, false
	}
	pid, err1 := strconv.Atoi(fields[0])
	ppid, err2 := strconv.Atoi(fields[1])
	pgid, err3 := strconv.Atoi(fields[2])
	if err1 != nil || err2 != nil || err3 != nil || pid <= 0 {
		return Entry{}, false
	}
	state := ""
	if len(fields) >= processStateFields {
		state = fields[3]
	}
	return Entry{pid: pid, ppid: ppid, pgid: pgid, state: state}, true
}

func collectDescendantPIDs(rootPID int, entries []Entry) ([]int, int) {
	children := make(map[int][]int)
	rootPGID := 0
	for _, e := range entries {
		if e.pid <= 1 {
			continue
		}
		if e.pid == rootPID {
			rootPGID = e.pgid
		}
		children[e.ppid] = append(children[e.ppid], e.pid)
	}
	visited := map[int]bool{rootPID: true}
	queue := []int{rootPID}
	out := []int{rootPID}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		for _, child := range children[cur] {
			if visited[child] {
				continue
			}
			visited[child] = true
			out = append(out, child)
			queue = append(queue, child)
		}
	}
	return out, rootPGID
}

func collectSafeGroupMembers(pgid int, entries []Entry, existing map[int]bool) []int {
	if pgid <= 1 {
		return nil
	}
	var extra []int
	for _, e := range entries {
		if e.pid <= 1 || e.pgid != pgid || existing[e.pid] {
			continue
		}
		existing[e.pid] = true
		extra = append(extra, e.pid)
	}
	return extra
}

func partitionRetirementTargets(candidates []int, protected map[int]bool) ([]int, []int) {
	var safe []int
	var skipped []int
	for _, pid := range candidates {
		if pid <= 1 {
			continue
		}
		if protected[pid] {
			skipped = append(skipped, pid)
			continue
		}
		safe = append(safe, pid)
	}
	return sortedUniquePIDs(safe), sortedUniquePIDs(skipped)
}

func sortedUniquePIDs(pids []int) []int {
	if len(pids) == 0 {
		return nil
	}
	seen := make(map[int]bool, len(pids))
	out := make([]int, 0, len(pids))
	for _, p := range pids {
		if p <= 0 || seen[p] {
			continue
		}
		seen[p] = true
		out = append(out, p)
	}
	sort.Ints(out)
	return out
}

func isZombieProcState(state string) bool {
	return len(state) > 0 && (state[0] == 'Z' || state[0] == 'z')
}
