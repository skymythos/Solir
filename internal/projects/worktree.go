package projects

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	minStatusLineBytes = 4
	minDiffPathBytes   = 3
	maxPreviewLines    = 120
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
	diff := ReadWorktreeDiff(ctx, workDir, baseCommit)
	return diff.Summary, diff.Files
}

type DiffManifest struct {
	Summary  string
	Files    []DiffFile
	Complete bool
}

func ReadWorktreeDiff(ctx context.Context, workDir, baseCommit string) DiffManifest {
	if workDir == "" || !isGitRepo(ctx, workDir) {
		return DiffManifest{Summary: "not a Git repository"}
	}
	ref := strings.TrimSpace(baseCommit)
	if ref == "" && hasGitHEAD(ctx, workDir) {
		ref = "HEAD"
	}
	statusOut, err := RunGit(ctx, workDir, "-c", "core.quotepath=false", "status", "--porcelain", "--no-renames", "--untracked-files=all")
	if err != nil {
		return DiffManifest{Summary: "Git status unavailable"}
	}
	numstatOut, patchOut, err := collectGitDiffOutput(ctx, workDir, ref)
	if err != nil {
		return DiffManifest{Summary: "Git diff unavailable"}
	}
	statByFile := parseGitNumstat(numstatOut)
	patchByFile := splitUnifiedDiff(patchOut)
	files, seen := parseGitStatusFiles(workDir, statusOut, statByFile, patchByFile)
	files = appendUnseenStatFiles(files, seen, statByFile, patchByFile)
	if len(files) == 0 && (statusOut != "" || numstatOut != "" || patchOut != "") {
		return DiffManifest{Summary: "No reviewable paths"}
	}
	return DiffManifest{Summary: summarizeDiffFiles(files), Files: files, Complete: true}
}

func collectGitDiffOutput(ctx context.Context, workDir, ref string) (string, string, error) {
	args := []string{"-c", "core.quotepath=false", "diff", "--no-renames", "--no-textconv", "--no-ext-diff"}
	if ref != "" {
		args = append(args, ref)
	}
	stats, err := RunGit(ctx, workDir, append(args, "--numstat")...)
	if err != nil {
		return "", "", err
	}
	patch, err := RunGit(ctx, workDir, args...)
	return stats, patch, err
}

func parseGitNumstat(numstatOut string) map[string][2]int {
	statByFile := map[string][2]int{}
	for line := range strings.SplitSeq(strings.TrimSpace(numstatOut), "\n") {
		if line == "" {
			continue
		}
		parts := strings.Split(line, "\t")
		if len(parts) < numstatFields {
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
			patch, addedLines := readUntrackedPreview(workDir, path, false)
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
	if len(line) < minStatusLineBytes {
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
	body := strings.TrimPrefix(raw, "diff --git ")
	for section := range strings.SplitSeq(body, "\ndiff --git ") {
		header, _, ok := strings.Cut(section, "\n")
		if !ok {
			continue
		}
		path, valid := diffHeaderPath(header)
		if !valid {
			continue
		}
		data := "diff --git " + section
		if !strings.HasSuffix(data, "\n") {
			data += "\n"
		}
		out[path] = data
	}
	return out
}

func diffHeaderPath(header string) (string, bool) {
	if strings.HasPrefix(header, "\"a/") {
		_, quoted, ok := strings.Cut(header, "\" \"b/")
		if !ok {
			return "", false
		}
		decoded, err := strconv.Unquote("\"" + quoted)
		return decoded, err == nil
	}
	mid := len(header) / 2
	if mid < minDiffPathBytes || header[mid] != ' ' {
		return "", false
	}
	path, ok := strings.CutPrefix(header[:mid], "a/")
	return path, ok && header[mid+1:] == "b/"+path
}

const untrackedLimit = 128 * 1024

func regularPreview(dir, path string, limit int64) ([]byte, os.FileMode, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, 0, err
	}
	defer func() { _ = root.Close() }()
	info, err := root.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit {
		return nil, 0, errors.New("invalid preview file")
	}
	file, err := root.Open(path)
	if err != nil {
		return nil, 0, err
	}
	defer func() { _ = file.Close() }()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, 0, errors.New("preview file changed")
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return nil, 0, err
	}
	if int64(len(data)) > limit {
		return nil, 0, errReviewLimit
	}
	return data, opened.Mode(), nil
}

func untrackedSource(dir, path string) (string, string, bool) {
	data, mode, err := regularPreview(dir, path, untrackedLimit)
	if err != nil || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return "", "", false
	}
	if mode&0o100 != 0 {
		return string(data), "100755", true
	}
	return string(data), "100644", true
}

func patchPath(path string) string {
	if strings.ContainsAny(path, " \t\"\\") || !strconv.CanBackquote(path) {
		return strconv.Quote(path)
	}
	return path
}

func readUntrackedPreview(dir, path string, full bool) (string, int) {
	data, mode, ok := untrackedSource(dir, path)
	if !ok {
		return "", 0
	}
	var b strings.Builder
	dst := patchPath("b/" + path)
	fmt.Fprintf(&b, "diff --git %s %s\nnew file mode %s\n", patchPath("a/"+path), dst, mode)
	if data == "" {
		return b.String(), 0
	}
	lines := strings.Split(strings.TrimSuffix(data, "\n"), "\n")
	fmt.Fprintf(&b, "--- /dev/null\n+++ %s\n@@ -0,0 +1,%d @@\n", dst, len(lines))
	for i, line := range lines {
		if !full && i >= maxPreviewLines {
			b.WriteString("... (truncated)")
			return b.String(), len(lines)
		}
		b.WriteByte('+')
		b.WriteString(line)
		b.WriteByte('\n')
	}
	if !strings.HasSuffix(data, "\n") {
		b.WriteString("\\ No newline at end of file\n")
	}
	return b.String(), len(lines)
}

func truncateString(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	for maxLen > 0 && !utf8.RuneStart(s[maxLen]) {
		maxLen--
	}
	return s[:maxLen] + "\n... (truncated)"
}
