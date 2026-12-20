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

// ExpandHome expands a leading ~/ path using userHome.
func ExpandHome(path, userHome string) string {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" {
		return ""
	}
	if userHome == "" {
		userHome, _ = os.UserHomeDir()
	}
	if trimmed == "~" && userHome != "" {
		return userHome
	}
	if strings.HasPrefix(trimmed, "~/") && userHome != "" {
		return filepath.Join(userHome, trimmed[2:])
	}
	return filepath.Clean(trimmed)
}

// ResolveGitHead returns the current commit SHA of dir, or "" when dir is not a git repo with HEAD.
func ResolveGitHead(ctx context.Context, dir string) string {
	if dir == "" || !isGitRepo(ctx, dir) || !hasGitHEAD(ctx, dir) {
		return ""
	}
	out, err := runGit(ctx, dir, "rev-parse", "HEAD")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

// PrepareSessionWorktree creates an isolated git worktree (`solir/<slug>-<shortid>`) when repoDir is a git repository with HEAD.
// Unlike PrepareWorktree, failures to create a git worktree return an explicit error instead of silently falling back to direct mode.
func PrepareSessionWorktree(ctx context.Context, repoDir, worktreeBase, sessionID, title string) (workDir, mode, branch, baseCommit string, err error) {
	info, statErr := os.Stat(repoDir)
	if statErr != nil || !info.IsDir() {
		return "", "", "", "", fmt.Errorf("project directory missing or inaccessible: %s", repoDir)
	}
	if !isGitRepo(ctx, repoDir) || !hasGitHEAD(ctx, repoDir) {
		return repoDir, "direct", currentGitBranch(ctx, repoDir), "", nil
	}

	baseCommit = ResolveGitHead(ctx, repoDir)
	shortID := sessionID
	if len(shortID) > 8 {
		shortID = shortID[len(shortID)-8:]
	}
	slug := slugify(title)
	if slug == "" {
		slug = "thread"
	}
	branch = fmt.Sprintf("solir/%s-%s", slug, shortID)
	wtPath := filepath.Join(worktreeBase, slug+"-"+shortID)
	if mkErr := os.MkdirAll(filepath.Dir(wtPath), 0o755); mkErr != nil {
		return "", "", "", "", mkErr
	}
	if _, sErr := os.Stat(wtPath); sErr == nil {
		_ = os.RemoveAll(wtPath)
	}

	out, wErr := runGit(ctx, repoDir, "worktree", "add", "-b", branch, wtPath, "HEAD")
	if wErr != nil {
		return "", "", "", "", fmt.Errorf("git worktree add failed (%w): %s", wErr, strings.TrimSpace(out))
	}
	return wtPath, "worktree", branch, baseCommit, nil
}

// PrepareWorktree creates an isolated git worktree (`skybot/<slug>-<shortid>`) when repoDir is a git repository with HEAD.
// For non-git directories or empty repositories, it safely falls back to direct mode on repoDir.
func PrepareWorktree(ctx context.Context, repoDir, worktreeBase, threadID, title string) (workDir, mode, branch string, err error) {
	info, statErr := os.Stat(repoDir)
	if statErr != nil || !info.IsDir() {
		return "", "", "", fmt.Errorf("project directory does not exist or is inaccessible: %s", repoDir)
	}

	if !isGitRepo(ctx, repoDir) || !hasGitHEAD(ctx, repoDir) {
		return repoDir, "direct", "direct", nil
	}

	shortID := threadID
	if len(shortID) > 8 {
		shortID = shortID[len(shortID)-8:]
	}
	slug := slugify(title)
	if slug == "" {
		slug = "task"
	}
	branch = fmt.Sprintf("skybot/%s-%s", slug, shortID)
	wtPath := filepath.Join(worktreeBase, slug+"-"+shortID)
	_ = os.MkdirAll(filepath.Dir(wtPath), 0o755)
	if _, err := os.Stat(wtPath); err == nil {
		_ = os.RemoveAll(wtPath)
	}

	cmd := exec.CommandContext(ctx, "git", "-C", repoDir, "worktree", "add", "-b", branch, wtPath, "HEAD")
	if out, wErr := cmd.CombinedOutput(); wErr != nil {
		// Retry once without -b if branch already exists or fall back cleanly.
		cmd2 := exec.CommandContext(ctx, "git", "-C", repoDir, "worktree", "add", "--detach", wtPath, "HEAD")
		if _, wErr2 := cmd2.CombinedOutput(); wErr2 != nil {
			return repoDir, "direct", currentGitBranch(ctx, repoDir), fmt.Errorf("git worktree creation failed (%w): %s", wErr, strings.TrimSpace(string(out)))
		}
		branch = "detached"
	}
	return wtPath, "worktree", branch, nil
}

// CollectDiff gathers git status, per-file line counts, and bounded patch previews inside workDir.
func CollectDiff(ctx context.Context, workDir string) (summary string, files []DiffFile) {
	return CollectWorktreeDiff(ctx, workDir, "")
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
	statusOut, _ := runGit(ctx, workDir, "status", "--porcelain")
	numstatOut, patchOut := collectGitDiffOutput(ctx, workDir, ref)

	statByFile := parseGitNumstat(numstatOut)
	patchByFile := splitUnifiedDiff(patchOut)

	files, seen := parseGitStatusFiles(workDir, statusOut, statByFile, patchByFile)
	files = appendUnseenStatFiles(files, seen, statByFile, patchByFile)
	return summarizeDiffFiles(files), files
}

func collectGitDiffOutput(ctx context.Context, workDir, ref string) (string, string) {
	if ref != "" {
		numstatOut, _ := runGit(ctx, workDir, "diff", ref, "--numstat")
		patchOut, _ := runGit(ctx, workDir, "diff", ref, "--no-ext-diff")
		return numstatOut, patchOut
	}
	numstatOut, _ := runGit(ctx, workDir, "diff", "--numstat")
	patchOut, _ := runGit(ctx, workDir, "diff", "--no-ext-diff")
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
		if !ok {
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
		if _, ok := seen[path]; ok {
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
		return "Working tree clean; no file changes"
	}
	totalAdd, totalDel := 0, 0
	for _, f := range files {
		totalAdd += f.Added
		totalDel += f.Deleted
	}
	return fmt.Sprintf("%d file(s) changed (+%d / -%d lines)", len(files), totalAdd, totalDel)
}

// InspectRepo reports whether dir is a Git working tree and its current branch name.
func InspectRepo(ctx context.Context, dir string) (isGit bool, branch string) {
	if dir == "" || !isGitRepo(ctx, dir) {
		return false, ""
	}
	return true, currentGitBranch(ctx, dir)
}

// RemoveWorktreeAndBranch removes an isolated git worktree and deletes its temporary thread branch.
func RemoveWorktreeAndBranch(ctx context.Context, repoDir, worktreeBase, worktreePath, branch string) error {
	rmErr := RemoveWorktree(ctx, repoDir, worktreeBase, worktreePath)
	cleanBranch := strings.TrimSpace(branch)
	if repoDir != "" && isGitRepo(ctx, repoDir) && (strings.HasPrefix(cleanBranch, "solir/") || strings.HasPrefix(cleanBranch, "skybot/")) {
		_, _ = runGit(ctx, repoDir, "branch", "-D", cleanBranch)
	}
	return rmErr
}

// MergeWorktreeResult captures the outcome of squash-merging a thread worktree into the main repository.
type MergeWorktreeResult struct {
	Merged        bool
	TargetBranch  string
	Detail        string
	ConflictFiles []string
}

// MergeWorktreeIntoProject commits any pending worktree edits, validates the main repo is clean,
// and squash-merges branch into repoDir (rolling back cleanly on conflicts).
func MergeWorktreeIntoProject(ctx context.Context, repoDir, worktreePath, branch, baseCommit, commitMsg string) (MergeWorktreeResult, error) {
	_ = baseCommit
	if err := validateMergeInputs(ctx, repoDir, worktreePath, branch); err != nil {
		return MergeWorktreeResult{}, err
	}
	msg := strings.TrimSpace(commitMsg)
	if msg == "" {
		msg = "solir: merge thread " + branch
	}
	if err := commitDirtyWorktree(ctx, worktreePath, msg); err != nil {
		return MergeWorktreeResult{}, err
	}
	targetBranch := currentGitBranch(ctx, repoDir)
	if err := ensureMainRepoCleanForMerge(ctx, repoDir); err != nil {
		return MergeWorktreeResult{}, err
	}
	if _, diffErr := runGit(ctx, repoDir, "diff", "--quiet", "HEAD", branch); diffErr == nil {
		return MergeWorktreeResult{Merged: true, TargetBranch: targetBranch, Detail: "No changes to merge"}, nil
	}
	return applySquashMerge(ctx, repoDir, branch, targetBranch, msg)
}

func validateMergeInputs(ctx context.Context, repoDir, worktreePath, branch string) error {
	if repoDir == "" || !isGitRepo(ctx, repoDir) {
		return fmt.Errorf("main project directory is not a git repository: %s", repoDir)
	}
	if worktreePath == "" || !isGitRepo(ctx, worktreePath) {
		return fmt.Errorf("thread worktree is not a git repository: %s", worktreePath)
	}
	if strings.TrimSpace(branch) == "" {
		return fmt.Errorf("thread branch is required for merge")
	}
	return nil
}

func commitDirtyWorktree(ctx context.Context, worktreePath, commitMsg string) error {
	statusOut, err := runGit(ctx, worktreePath, "status", "--porcelain")
	if err != nil {
		return fmt.Errorf("inspect worktree status: %w", err)
	}
	if strings.TrimSpace(statusOut) == "" {
		return nil
	}
	if out, addErr := runGit(ctx, worktreePath, "add", "-A"); addErr != nil {
		return fmt.Errorf("stage worktree changes (%w): %s", addErr, strings.TrimSpace(out))
	}
	if out, cErr := runGit(ctx, worktreePath, "-c", "user.name=Solir", "-c", "user.email=solir@local", "commit", "-m", commitMsg); cErr != nil {
		return fmt.Errorf("commit worktree changes (%w): %s", cErr, strings.TrimSpace(out))
	}
	return nil
}

func ensureMainRepoCleanForMerge(ctx context.Context, repoDir string) error {
	statusOut, err := runGit(ctx, repoDir, "status", "--porcelain", "--untracked-files=no")
	if err != nil {
		return fmt.Errorf("inspect main repo status: %w", err)
	}
	if strings.TrimSpace(statusOut) != "" {
		return fmt.Errorf("main workspace has uncommitted changes; commit or stash before merging thread")
	}
	return nil
}

func applySquashMerge(ctx context.Context, repoDir, branch, targetBranch, commitMsg string) (MergeWorktreeResult, error) {
	if out, mErr := runGit(ctx, repoDir, "merge", "--squash", branch); mErr != nil {
		conflictOut, _ := runGit(ctx, repoDir, "diff", "--name-only", "--diff-filter=U")
		conflicts := parseNonEmptyLines(conflictOut)
		_, _ = runGit(ctx, repoDir, "reset", "--merge")
		detail := "Merge conflict detected"
		if len(conflicts) == 0 && strings.TrimSpace(out) != "" {
			detail = strings.TrimSpace(out)
		}
		return MergeWorktreeResult{
			Merged:        false,
			TargetBranch:  targetBranch,
			Detail:        detail,
			ConflictFiles: conflicts,
		}, nil
	}
	if out, cErr := runGit(ctx, repoDir, "-c", "user.name=Solir", "-c", "user.email=solir@local", "commit", "-m", commitMsg); cErr != nil {
		_, _ = runGit(ctx, repoDir, "reset", "--merge")
		return MergeWorktreeResult{}, fmt.Errorf("commit squashed merge (%w): %s", cErr, strings.TrimSpace(out))
	}
	return MergeWorktreeResult{
		Merged:       true,
		TargetBranch: targetBranch,
		Detail:       fmt.Sprintf("Merged %s into %s", branch, targetBranch),
	}, nil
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

// RemoveWorktree removes an isolated git worktree safely under worktreeBase.
func RemoveWorktree(ctx context.Context, repoDir, worktreeBase, worktreePath string) error {
	if worktreePath == "" || worktreeBase == "" {
		return nil
	}
	absBase, err1 := filepath.Abs(worktreeBase)
	absTarget, err2 := filepath.Abs(worktreePath)
	if err1 != nil || err2 != nil {
		return nil
	}
	rel, err := filepath.Rel(absBase, absTarget)
	if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
		return fmt.Errorf("refusing to remove path outside worktrees: %s", worktreePath)
	}
	if repoDir != "" && isGitRepo(ctx, repoDir) {
		if _, gErr := runGit(ctx, repoDir, "worktree", "remove", "--force", absTarget); gErr == nil {
			_, _ = runGit(ctx, repoDir, "worktree", "prune")
			return nil
		}
	}
	return os.RemoveAll(absTarget)
}

func isGitRepo(ctx context.Context, dir string) bool {
	out, err := runGit(ctx, dir, "rev-parse", "--is-inside-work-tree")
	return err == nil && strings.TrimSpace(out) == "true"
}

func hasGitHEAD(ctx context.Context, dir string) bool {
	_, err := runGit(ctx, dir, "rev-parse", "--verify", "HEAD")
	return err == nil
}

func currentGitBranch(ctx context.Context, dir string) string {
	out, err := runGit(ctx, dir, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return "main"
	}
	if branch := strings.TrimSpace(out); branch != "" {
		return branch
	}
	return "main"
}

func RunGit(ctx context.Context, dir string, args ...string) (string, error) {
	return runGit(ctx, dir, args...)
}

func runGit(ctx context.Context, dir string, args ...string) (string, error) {
	full := append([]string{"-C", dir}, args...)
	out, err := exec.CommandContext(ctx, "git", full...).CombinedOutput()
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
	if err != nil || info.Mode()&os.ModeSymlink != 0 || info.IsDir() || info.Size() > 128*1024 {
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

func slugify(s string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			prevDash = false
		} else if !prevDash && b.Len() > 0 {
			b.WriteByte('-')
			prevDash = true
		}
		if b.Len() >= 24 {
			break
		}
	}
	return strings.Trim(b.String(), "-")
}

func truncateString(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen] + "\n... (truncated)"
}
