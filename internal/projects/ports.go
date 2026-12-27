package projects

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"syscall"
)

const (
	minPortRecordBytes  = 2
	socketFields        = 5
	processMatches      = 3
	maxPortNumber       = 65535
	processFields       = 2
	initialPortCapacity = 4
)

const maxAncestorWalkDepth = 16

type ListeningPortEntry struct {
	Port         int
	Address      string
	PID          int
	Command      string
	Cwd          string
	ProjectID    string
	URL          string
	OwnedBySolir bool
}

type normalizedProjectDir struct {
	id  string
	dir string
}

var ssUsersEntryRE = regexp.MustCompile(`\("([^"]+)",pid=(\d+)`)

func ListListeningPorts(ctx context.Context, projectDirs map[string]string) ([]ListeningPortEntry, error) {
	entries, err := scanOSListeningPorts(ctx)
	if err != nil {
		return nil, err
	}
	if len(entries) == 0 {
		return []ListeningPortEntry{}, nil
	}
	cwds := resolveListeningProcessCwds(ctx, entries)
	projects := normalizeProjectDirsForPortMap(projectDirs)
	solirPIDs := collectSolirAncestorPIDs(ctx)

	for i := range entries {
		cwd := cwds[entries[i].PID]
		entries[i].Cwd = cwd
		entries[i].ProjectID = matchProjectIDForCwd(cwd, projects)
		entries[i].URL = localListeningURL(entries[i].Address, entries[i].Port)
		entries[i].OwnedBySolir = solirPIDs[entries[i].PID]
	}
	sortListeningPorts(entries)
	return entries, nil
}

func localListeningURL(address string, port int) string {
	switch strings.TrimSpace(address) {
	case "::1", "[::1]", "::", "[::]":
		return fmt.Sprintf("http://[::1]:%d", port)
	default:
		return fmt.Sprintf("http://127.0.0.1:%d", port)
	}
}

func KillListeningPort(pid int, protectedPIDs map[int]bool) error {
	if pid <= 1 {
		return fmt.Errorf("refusing to kill invalid or system pid %d", pid)
	}
	if pid == os.Getpid() || pid == os.Getppid() || protectedPIDs[pid] {
		return fmt.Errorf("refusing to kill protected Solir process pid %d", pid)
	}
	ancestors := collectSolirAncestorPIDs(context.Background())
	if ancestors[pid] {
		return fmt.Errorf("refusing to kill protected Solir ancestor pid %d", pid)
	}
	proc, err := os.FindProcess(pid)
	if err != nil {
		return fmt.Errorf("locate pid %d: %w", pid, err)
	}
	if err := proc.Signal(syscall.SIGTERM); err != nil {
		return fmt.Errorf("send SIGTERM to pid %d: %w", pid, err)
	}
	return nil
}

func scanOSListeningPorts(ctx context.Context) ([]ListeningPortEntry, error) {
	switch runtime.GOOS {
	case "darwin":
		return scanDarwinListeningPorts(ctx)
	case "linux":
		return scanLinuxListeningPorts(ctx)
	default:
		return []ListeningPortEntry{}, nil
	}
}

func scanDarwinListeningPorts(ctx context.Context) ([]ListeningPortEntry, error) {
	cmd := exec.CommandContext(ctx, "lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn")
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	err := cmd.Run()
	if err != nil && stdout.Len() == 0 {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return []ListeningPortEntry{}, nil
	}
	return parseLsofListeningOutput(stdout.String()), nil
}

func scanLinuxListeningPorts(ctx context.Context) ([]ListeningPortEntry, error) {
	cmd := exec.CommandContext(ctx, "ss", "-ltnp")
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	if err := cmd.Run(); err != nil && stdout.Len() == 0 {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return []ListeningPortEntry{}, nil
	}
	return parseSSListeningOutput(stdout.String()), nil
}

func parseLsofListeningOutput(raw string) []ListeningPortEntry {
	var out []ListeningPortEntry
	seen := make(map[string]struct{})
	curPID := 0
	curCmd := ""
	for line := range strings.SplitSeq(raw, "\n") {
		line = strings.TrimSuffix(line, "\r")
		if len(line) < minPortRecordBytes {
			continue
		}
		prefix := line[0]
		value := line[1:]
		switch prefix {
		case 'p':
			pid, err := strconv.Atoi(strings.TrimSpace(value))
			if err != nil {
				curPID = 0
				curCmd = ""
				continue
			}
			curPID = pid
			curCmd = ""
		case 'c':
			curCmd = strings.TrimSpace(value)
		case 'n':
			entry, ok := buildListeningEntryFromLsofName(curPID, curCmd, value)
			if !ok {
				continue
			}
			key := fmt.Sprintf("%d:%d:%s", entry.PID, entry.Port, entry.Address)
			if _, dup := seen[key]; dup {
				continue
			}
			seen[key] = struct{}{}
			out = append(out, entry)
		}
	}
	return out
}

func buildListeningEntryFromLsofName(pid int, command, rawName string) (ListeningPortEntry, bool) {
	if pid <= 0 {
		return ListeningPortEntry{}, false
	}
	addr, port, ok := parseHostPortEndpoint(rawName)
	if !ok {
		return ListeningPortEntry{}, false
	}
	return ListeningPortEntry{
		Port:    port,
		Address: addr,
		PID:     pid,
		Command: command,
	}, true
}

func parseSSListeningOutput(raw string) []ListeningPortEntry {
	var out []ListeningPortEntry
	seen := make(map[string]struct{})
	for line := range strings.SplitSeq(raw, "\n") {
		fields := strings.Fields(line)
		if len(fields) < socketFields || fields[0] != "LISTEN" {
			continue
		}
		addr, port, ok := parseHostPortEndpoint(fields[3])
		if !ok {
			continue
		}
		cmdName, pid := parseSSProcessInfo(line)
		key := fmt.Sprintf("%d:%d:%s", pid, port, addr)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, ListeningPortEntry{
			Port:    port,
			Address: addr,
			PID:     pid,
			Command: cmdName,
		})
	}
	return out
}

func parseSSProcessInfo(line string) (string, int) {
	matches := ssUsersEntryRE.FindStringSubmatch(line)
	if len(matches) < processMatches {
		return "", 0
	}
	pid, err := strconv.Atoi(matches[2])
	if err != nil {
		return matches[1], 0
	}
	return matches[1], pid
}

func parseHostPortEndpoint(raw string) (string, int, bool) {
	trimmed := strings.TrimSpace(raw)
	if idx := strings.Index(trimmed, " ("); idx > 0 {
		trimmed = strings.TrimSpace(trimmed[:idx])
	}
	colonIdx := strings.LastIndexByte(trimmed, ':')
	if colonIdx < 0 || colonIdx+1 >= len(trimmed) {
		return "", 0, false
	}
	host := strings.TrimSpace(trimmed[:colonIdx])
	portStr := strings.TrimSpace(trimmed[colonIdx+1:])
	port, err := strconv.Atoi(portStr)
	if err != nil || port <= 0 || port > maxPortNumber {
		return "", 0, false
	}
	if host == "" {
		host = "*"
	}
	return host, port, true
}

func resolveListeningProcessCwds(ctx context.Context, entries []ListeningPortEntry) map[int]string {
	pids := collectUniquePIDs(entries)
	if len(pids) == 0 {
		return map[int]string{}
	}
	if runtime.GOOS == "linux" {
		return resolveLinuxProcessCwds(pids)
	}
	if runtime.GOOS == "darwin" {
		return resolveDarwinProcessCwds(ctx, pids)
	}
	return map[int]string{}
}

func collectUniquePIDs(entries []ListeningPortEntry) []int {
	seen := make(map[int]struct{}, len(entries))
	out := make([]int, 0, len(entries))
	for _, e := range entries {
		if e.PID <= 0 {
			continue
		}
		if _, ok := seen[e.PID]; ok {
			continue
		}
		seen[e.PID] = struct{}{}
		out = append(out, e.PID)
	}
	return out
}

func resolveLinuxProcessCwds(pids []int) map[int]string {
	cwds := make(map[int]string, len(pids))
	for _, pid := range pids {
		target, err := os.Readlink(fmt.Sprintf("/proc/%d/cwd", pid))
		if err == nil && strings.TrimSpace(target) != "" {
			cwds[pid] = target
		}
	}
	return cwds
}

func resolveDarwinProcessCwds(ctx context.Context, pids []int) map[int]string {
	parts := make([]string, 0, len(pids))
	for _, pid := range pids {
		parts = append(parts, strconv.Itoa(pid))
	}
	cmd := exec.CommandContext(ctx, "lsof", "-a", "-p", strings.Join(parts, ","), "-d", "cwd", "-F", "pn")
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	_ = cmd.Run()
	return parseLsofCwdOutput(stdout.String())
}

func parseLsofCwdOutput(raw string) map[int]string {
	cwds := make(map[int]string)
	curPID := 0
	for line := range strings.SplitSeq(raw, "\n") {
		line = strings.TrimSuffix(line, "\r")
		if len(line) < processFields {
			continue
		}
		switch line[0] {
		case 'p':
			pid, err := strconv.Atoi(strings.TrimSpace(line[1:]))
			if err != nil {
				curPID = 0
				continue
			}
			curPID = pid
		case 'n':
			if curPID > 0 {
				cwds[curPID] = strings.TrimSpace(line[1:])
			}
		}
	}
	return cwds
}

func normalizeProjectDirsForPortMap(projectDirs map[string]string) []normalizedProjectDir {
	out := make([]normalizedProjectDir, 0, len(projectDirs))
	for id, rawDir := range projectDirs {
		cleanID := strings.TrimSpace(id)
		cleanDir := strings.TrimSpace(rawDir)
		if cleanID == "" || cleanDir == "" {
			continue
		}
		resolved, err := evalWorkspaceRoot(cleanDir)
		if err != nil {
			resolved = filepath.Clean(cleanDir)
		}
		out = append(out, normalizedProjectDir{id: cleanID, dir: resolved})
	}
	slices.SortFunc(out, func(a, b normalizedProjectDir) int {
		if len(a.dir) != len(b.dir) {
			return len(b.dir) - len(a.dir)
		}
		return strings.Compare(a.id, b.id)
	})
	return out
}

func matchProjectIDForCwd(cwd string, projects []normalizedProjectDir) string {
	cleanCwd := strings.TrimSpace(cwd)
	if cleanCwd == "" || len(projects) == 0 {
		return ""
	}
	resolved, err := evalWorkspaceRoot(cleanCwd)
	if err != nil {
		resolved = filepath.Clean(cleanCwd)
	}
	for _, proj := range projects {
		if pathWithinRoot(proj.dir, resolved) {
			return proj.id
		}
	}
	return ""
}

func collectSolirAncestorPIDs(ctx context.Context) map[int]bool {
	out := make(map[int]bool, initialPortCapacity)
	cur := os.Getpid()
	if cur > 1 {
		out[cur] = true
	}
	ppid := os.Getppid()
	if ppid > 1 {
		out[ppid] = true
	}
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		return out
	}
	walk := ppid
	for range maxAncestorWalkDepth {
		if walk <= 1 {
			break
		}
		next := readParentPID(ctx, walk)
		if next <= 1 || out[next] {
			break
		}
		out[next] = true
		walk = next
	}
	return out
}

func readParentPID(ctx context.Context, pid int) int {
	cmd := exec.CommandContext(ctx, "ps", "-o", "ppid=", "-p", strconv.Itoa(pid))
	out, err := cmd.Output()
	if err != nil {
		return 0
	}
	ppid, err := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil || ppid <= 0 {
		return 0
	}
	return ppid
}

func sortListeningPorts(entries []ListeningPortEntry) {
	slices.SortFunc(entries, func(a, b ListeningPortEntry) int {
		if a.Port != b.Port {
			return a.Port - b.Port
		}
		if a.PID != b.PID {
			return a.PID - b.PID
		}
		return strings.Compare(a.Address, b.Address)
	})
}
