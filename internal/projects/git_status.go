package projects

import (
	"context"
	"path/filepath"
	"strconv"
	"strings"
)

const (
	branchHeaderFields = 2
	ordinaryFields     = 9
	renamedFields      = 10
	unmergedFields     = 11
	statusCodeBytes    = 2
	numstatFields      = 3
)

func parsePorcelainV2Status(raw string) GitStatusResult {
	res := GitStatusResult{Files: []GitFileStatus{}}
	for line := range strings.SplitSeq(raw, "\n") {
		line = strings.TrimSuffix(line, "\r")
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "# ") {
			applyPorcelainHeader(&res, line)
			continue
		}
		if entry, ok := parsePorcelainEntry(line); ok {
			res.Files = append(res.Files, entry)
		}
	}
	return res
}

func applyPorcelainHeader(res *GitStatusResult, line string) {
	switch {
	case strings.HasPrefix(line, "# branch.oid "):
		oid := strings.TrimSpace(strings.TrimPrefix(line, "# branch.oid "))
		if oid != "(initial)" {
			res.HeadSHA = oid
		}
	case strings.HasPrefix(line, "# branch.head "):
		res.Branch = strings.TrimSpace(strings.TrimPrefix(line, "# branch.head "))
	case strings.HasPrefix(line, "# branch.upstream "):
		res.Upstream = strings.TrimSpace(strings.TrimPrefix(line, "# branch.upstream "))
	case strings.HasPrefix(line, "# branch.ab "):
		fields := strings.Fields(strings.TrimPrefix(line, "# branch.ab "))
		if len(fields) >= branchHeaderFields {
			res.Ahead = parseSignedMagnitude(fields[0])
			res.Behind = parseSignedMagnitude(fields[1])
		}
	}
}

func parseSignedMagnitude(token string) int {
	trimmed := strings.TrimLeft(strings.TrimSpace(token), "+-")
	n, err := strconv.Atoi(trimmed)
	if err != nil || n < 0 {
		return 0
	}
	return n
}

func parsePorcelainEntry(line string) (GitFileStatus, bool) {
	switch {
	case strings.HasPrefix(line, "1 "):
		parts := strings.SplitN(line, " ", ordinaryFields)
		if len(parts) < ordinaryFields {
			return GitFileStatus{}, false
		}
		staged, unstaged := splitXYCodes(parts[1])
		return GitFileStatus{Path: parts[8], StagedCode: staged, UnstagedCode: unstaged}, true
	case strings.HasPrefix(line, "2 "):
		parts := strings.SplitN(line, " ", renamedFields)
		if len(parts) < renamedFields {
			return GitFileStatus{}, false
		}
		path, _, _ := strings.Cut(parts[9], "\t")
		staged, unstaged := splitXYCodes(parts[1])
		return GitFileStatus{Path: path, StagedCode: staged, UnstagedCode: unstaged}, true
	case strings.HasPrefix(line, "u "):
		parts := strings.SplitN(line, " ", unmergedFields)
		if len(parts) < unmergedFields {
			return GitFileStatus{}, false
		}
		staged, unstaged := splitXYCodes(parts[1])
		return GitFileStatus{Path: parts[10], StagedCode: staged, UnstagedCode: unstaged, Conflicted: true}, true
	case strings.HasPrefix(line, "? "):
		path := strings.TrimPrefix(line, "? ")
		if path == "" {
			return GitFileStatus{}, false
		}
		return GitFileStatus{Path: path, UnstagedCode: "?", Untracked: true}, true
	default:
		return GitFileStatus{}, false
	}
}

func splitXYCodes(xy string) (string, string) {
	var staged, unstaged string
	if len(xy) >= 1 && xy[0] != '.' {
		staged = xy[0:1]
	}
	if len(xy) >= statusCodeBytes && xy[1] != '.' {
		unstaged = xy[1:2]
	}
	return staged, unstaged
}

func countGitStashes(ctx context.Context, dir string) int {
	out, err := RunGit(ctx, dir, "stash", "list")
	if err != nil {
		return 0
	}
	return len(parseNonEmptyLines(out))
}

func attachStatusNumstats(ctx context.Context, dir string, files []GitFileStatus) {
	if len(files) == 0 {
		return
	}
	totals := make(map[string][2]int, len(files))
	if stagedOut, err := RunGit(ctx, dir, "-c", "core.quotepath=false", "diff", "--cached", "--numstat"); err == nil {
		accumulateNumstat(totals, stagedOut)
	}
	if unstagedOut, err := RunGit(ctx, dir, "-c", "core.quotepath=false", "diff", "--numstat"); err == nil {
		accumulateNumstat(totals, unstagedOut)
	}
	for i := range files {
		counts := totals[files[i].Path]
		files[i].Additions = counts[0]
		files[i].Deletions = counts[1]
	}
}

func accumulateNumstat(totals map[string][2]int, raw string) {
	for line := range strings.SplitSeq(strings.TrimSpace(raw), "\n") {
		parts := strings.Split(line, "\t")
		if len(parts) < numstatFields {
			continue
		}
		add, addErr := strconv.Atoi(parts[0])
		del, delErr := strconv.Atoi(parts[1])
		if addErr != nil {
			add = 0
		}
		if delErr != nil {
			del = 0
		}
		path := normalizeNumstatPath(parts[2])
		cur := totals[path]
		totals[path] = [2]int{cur[0] + add, cur[1] + del}
	}
}

func normalizeNumstatPath(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if !strings.Contains(trimmed, " => ") {
		return trimmed
	}
	openIdx := strings.IndexByte(trimmed, '{')
	closeIdx := strings.IndexByte(trimmed, '}')
	if openIdx >= 0 && closeIdx > openIdx {
		inner := trimmed[openIdx+1 : closeIdx]
		if _, after, ok := strings.Cut(inner, " => "); ok {
			return filepath.ToSlash(filepath.Clean(trimmed[:openIdx] + after + trimmed[closeIdx+1:]))
		}
	}
	if _, after, ok := strings.Cut(trimmed, " => "); ok {
		return strings.TrimSpace(after)
	}
	return trimmed
}
