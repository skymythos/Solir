package projects

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

const maxDiffBytes = 32 * 1024

// ResolveGitHead returns the current commit SHA of dir, or "" when dir is not a git repo with HEAD.
func ResolveGitHead(ctx context.Context, dir string) string {
	if dir == "" || !isGitRepo(ctx, dir) || !hasGitHEAD(ctx, dir) {
		return ""
	}
	out, err := RunGit(ctx, dir, "rev-parse", "HEAD")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

// CollectWorktreeDiff gathers git status, per-file line counts, and bounded patch previews
// inside workDir relative to baseCommit (falling back to HEAD / working tree when empty).
func CollectWorktreeDiff(ctx context.Context, workDir, baseCommit string) (summary string, files []DiffFile) {
	files = []DiffFile{}
	if workDir == "" || !isGitRepo(ctx, workDir) {
		return "not a Git repository", files
	}

	ref := strings.TrimSpace(baseCommit)
	if ref == "" && hasGitHEAD(ctx, workDir) {
		ref = "HEAD"
	}
	statusOut, _ := RunGit(ctx, workDir, "-c", "core.quotepath=false", "status", "--porcelain", "--no-renames", "--untracked-files=all")
	numstatOut, patchOut := collectGitDiffOutput(ctx, workDir, ref)

	statByFile := parseGitNumstat(numstatOut)
	patchByFile := splitUnifiedDiff(patchOut)

	files, seen := parseGitStatusFiles(workDir, statusOut, statByFile, patchByFile)
	files = appendUnseenStatFiles(files, seen, statByFile, patchByFile)
	return summarizeDiffFiles(files), files
}

func collectGitDiffOutput(ctx context.Context, workDir, ref string) (string, string) {
	if ref != "" {
		numstatOut, _ := RunGit(ctx, workDir, "-c", "core.quotepath=false", "diff", "--no-renames", "--no-textconv", ref, "--numstat")
		patchOut, _ := RunGit(ctx, workDir, "-c", "core.quotepath=false", "diff", "--no-renames", "--no-textconv", ref, "--no-ext-diff")
		return numstatOut, patchOut
	}
	numstatOut, _ := RunGit(ctx, workDir, "-c", "core.quotepath=false", "diff", "--no-renames", "--no-textconv", "--numstat")
	patchOut, _ := RunGit(ctx, workDir, "-c", "core.quotepath=false", "diff", "--no-renames", "--no-textconv", "--no-ext-diff")
	return numstatOut, patchOut
}

func parseGitNumstat(numstatOut string) map[string][2]int {
	statByFile := map[string][2]int{}
	for line := range strings.SplitSeq(strings.TrimSpace(numstatOut), "\n") {
		if line == "" {
			continue
		}
		parts := strings.Split(line, "\t")
		if len(parts) < 3 {
			continue
		}
		add, _ := strconv.Atoi(parts[0])
		del, _ := strconv.Atoi(parts[1])
		statByFile[parts[2]] = [2]int{add, del}
	}
	return statByFile
}

func parseGitStatusFiles(workDir, statusOut string, statByFile map[string][2]int, patchByFile map[string]string) ([]DiffFile, map[string]struct{}) {
	files := []DiffFile{}
	seen := map[string]struct{}{}
	for line := range strings.SplitSeq(strings.TrimRight(statusOut, "\r\n"), "\n") {
		code, path, ok := parseStatusLine(line)
		if !ok || !sourcePathAllowed(path) {
			continue
		}
		seen[path] = struct{}{}
		counts := statByFile[path]
		patch := patchByFile[path]
		if patch == "" && code == "??" {
			patch, addedLines := readUntrackedPreview(path, filepath.Join(workDir, path))
			if counts[0] == 0 && addedLines > 0 {
				counts[0] = addedLines
			}
			files = append(files, DiffFile{
				Path:    path,
				Added:   counts[0],
				Deleted: counts[1],
				Patch:   truncateString(patch, maxDiffBytes),
			})
			continue
		}
		files = append(files, DiffFile{
			Path:    path,
			Added:   counts[0],
			Deleted: counts[1],
			Patch:   truncateString(patch, maxDiffBytes),
		})
	}
	return files, seen
}

func parseStatusLine(line string) (code, path string, ok bool) {
	if len(line) < 4 {
		return "", "", false
	}
	code = line[:2]
	path = strings.TrimSpace(line[3:])
	if idx := strings.Index(path, " -> "); idx >= 0 {
		path = path[idx+4:]
	}
	path = strings.Trim(path, `"`)
	if path == "" {
		return "", "", false
	}
	return code, path, true
}

func appendUnseenStatFiles(files []DiffFile, seen map[string]struct{}, statByFile map[string][2]int, patchByFile map[string]string) []DiffFile {
	for path, counts := range statByFile {
		if _, ok := seen[path]; ok || !sourcePathAllowed(path) {
			continue
		}
		files = append(files, DiffFile{
			Path:    path,
			Added:   counts[0],
			Deleted: counts[1],
			Patch:   truncateString(patchByFile[path], maxDiffBytes),
		})
	}
	return files
}

func summarizeDiffFiles(files []DiffFile) string {
	if len(files) == 0 {
		return "Working tree clean"
	}
	totalAdd, totalDel := 0, 0
	for _, f := range files {
		totalAdd += f.Added
		totalDel += f.Deleted
	}
	return fmt.Sprintf("%d files changed (+%d / -%d lines)", len(files), totalAdd, totalDel)
}

// InspectRepo reports whether dir is a Git working tree and its current branch name.
func InspectRepo(ctx context.Context, dir string) (isGit bool, branch string) {
	if dir == "" || !isGitRepo(ctx, dir) {
		return false, ""
	}
	return true, currentGitBranch(ctx, dir)
}

func parseNonEmptyLines(raw string) []string {
	var out []string
	for line := range strings.SplitSeq(raw, "\n") {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func isGitRepo(ctx context.Context, dir string) bool {
	out, err := RunGit(ctx, dir, "rev-parse", "--is-inside-work-tree")
	return err == nil && strings.TrimSpace(out) == "true"
}

func hasGitHEAD(ctx context.Context, dir string) bool {
	_, err := RunGit(ctx, dir, "rev-parse", "--verify", "HEAD")
	return err == nil
}

func currentGitBranch(ctx context.Context, dir string) string {
	out, err := RunGit(ctx, dir, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return "main"
	}
	if branch := strings.TrimSpace(out); branch != "" {
		return branch
	}
	return "main"
}

func gitCommand(ctx context.Context, dir string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir, "--no-optional-locks", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false"}, args...)...)
	for _, entry := range os.Environ() {
		if !strings.HasPrefix(entry, "GIT_") {
			cmd.Env = append(cmd.Env, entry)
		}
	}
	cmd.Env = append(cmd.Env, "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1", "GIT_TERMINAL_PROMPT=0", "GIT_NO_REPLACE_OBJECTS=1")
	return cmd
}

func RunGit(ctx context.Context, dir string, args ...string) (string, error) {
	out, err := gitCommand(ctx, dir, args...).CombinedOutput()
	return string(out), err
}

func splitUnifiedDiff(raw string) map[string]string {
	out := map[string]string{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	sections := strings.SplitSeq(raw, "diff --git ")
	for sec := range sections {
		sec = strings.TrimSpace(sec)
		if sec == "" {
			continue
		}
		full := "diff --git " + sec
		firstLine, _, _ := strings.Cut(sec, "\n")
		fields := strings.Fields(firstLine)
		if len(fields) >= 2 {
			target := strings.TrimPrefix(fields[len(fields)-1], "b/")
			out[target] = full
		}
	}
	return out
}

func readUntrackedPreview(relPath, fullPath string) (string, int) {
	info, err := os.Lstat(fullPath)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 128*1024 {
		return "", 0
	}
	raw, err := os.ReadFile(fullPath)
	if err != nil {
		return "", 0
	}
	trimmed := strings.TrimRight(string(raw), "\n")
	if trimmed == "" {
		return "", 0
	}
	lines := strings.Split(trimmed, "\n")
	shown := min(len(lines), 120)
	var b strings.Builder
	fmt.Fprintf(&b, "diff --git a/%s b/%s\nnew file mode 100644\n--- /dev/null\n+++ b/%s\n@@ -0,0 +1,%d @@\n", relPath, relPath, relPath, shown)
	for i := range shown {
		b.WriteByte('+')
		b.WriteString(lines[i])
		b.WriteByte('\n')
	}
	if len(lines) > shown {
		b.WriteString("+... (truncated)\n")
	}
	return b.String(), len(lines)
}

func truncateString(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen] + "\n... (truncated)"
}
