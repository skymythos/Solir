package projects

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
)

const (
	defaultGitLogLimit = 50
	maxGitLogLimit     = 200
)

type GitFileStatus struct {
	Path         string
	StagedCode   string
	UnstagedCode string
	Untracked    bool
	Conflicted   bool
	Additions    int
	Deletions    int
}

type GitStatusResult struct {
	IsGitRepo  bool
	Branch     string
	Upstream   string
	Ahead      int
	Behind     int
	HeadSHA    string
	Files      []GitFileStatus
	StashCount int
}

type GitCommitResult struct {
	CommitSHA string
	Summary   string
}

type GitBranchInfo struct {
	Name            string
	Current         bool
	Upstream        string
	HeadSHA         string
	Merged          bool
	UnmergedCommits int
}

type GitBranchesResult struct {
	CurrentBranch       string
	Branches            []GitBranchInfo
	RefusedUnmergedWork bool
	Detail              string
}

type GitStashEntry struct {
	Ref       string
	Message   string
	CreatedAt string
}

type GitStashResult struct {
	Entries []GitStashEntry
	Detail  string
}

type GitCommitEntry struct {
	SHA        string
	ShortSHA   string
	Subject    string
	Author     string
	AuthoredAt string
}

type GitLogAndSyncResult struct {
	Commits []GitCommitEntry
	Detail  string
}

func GitStatus(ctx context.Context, dir string) (GitStatusResult, error) {
	cleanDir := strings.TrimSpace(dir)
	if cleanDir == "" || !isGitRepo(ctx, cleanDir) {
		return GitStatusResult{IsGitRepo: false}, nil
	}
	statusOut, err := RunGit(ctx, cleanDir, "-c", "core.quotepath=false", "status", "--porcelain=v2", "--branch", "--untracked-files=all")
	if err != nil {
		return GitStatusResult{}, wrapGitErr("git status", statusOut, err)
	}
	res := parsePorcelainV2Status(statusOut)
	res.IsGitRepo = true
	if res.Branch == "" {
		res.Branch = currentGitBranch(ctx, cleanDir)
	}
	res.StashCount = countGitStashes(ctx, cleanDir)
	attachStatusNumstats(ctx, cleanDir, res.Files)
	return res, nil
}

func GitStageUnstage(ctx context.Context, dir string, paths []string, stage, all bool, patch string) error {
	cleanDir, err := requireGitRepoDir(ctx, dir)
	if err != nil {
		return err
	}
	if strings.TrimSpace(patch) != "" {
		return applyGitIndexPatch(ctx, cleanDir, patch, stage)
	}
	if all {
		return stageOrUnstageAll(ctx, cleanDir, stage)
	}
	cleanPaths, err := validateGitRelPaths(cleanDir, paths)
	if err != nil {
		return err
	}
	if stage {
		args := append([]string{"--literal-pathspecs", "add", "--"}, cleanPaths...)
		out, runErr := RunGit(ctx, cleanDir, args...)
		return wrapGitErr("git add", out, runErr)
	}
	if hasGitHEAD(ctx, cleanDir) {
		args := append([]string{"--literal-pathspecs", "reset", "HEAD", "--"}, cleanPaths...)
		out, runErr := RunGit(ctx, cleanDir, args...)
		return wrapGitErr("git reset", out, runErr)
	}
	args := append([]string{"--literal-pathspecs", "rm", "--cached", "--ignore-unmatch", "--"}, cleanPaths...)
	out, runErr := RunGit(ctx, cleanDir, args...)
	return wrapGitErr("git rm --cached", out, runErr)
}

func GitDiscard(ctx context.Context, dir string, paths []string, includeUntracked bool) error {
	cleanDir, err := requireGitRepoDir(ctx, dir)
	if err != nil {
		return err
	}
	if len(paths) == 0 {
		return discardAllWorkingChanges(ctx, cleanDir, includeUntracked)
	}
	cleanPaths, err := validateGitRelPaths(cleanDir, paths)
	if err != nil {
		return err
	}
	tracked, err := filterTrackedGitPaths(ctx, cleanDir, cleanPaths)
	if err != nil {
		return err
	}
	if len(tracked) > 0 {
		args := append([]string{"--literal-pathspecs", "checkout", "--"}, tracked...)
		if out, runErr := RunGit(ctx, cleanDir, args...); runErr != nil {
			return wrapGitErr("git checkout", out, runErr)
		}
	}
	if includeUntracked {
		args := append([]string{"--literal-pathspecs", "clean", "-fd", "--"}, cleanPaths...)
		if out, runErr := RunGit(ctx, cleanDir, args...); runErr != nil {
			return wrapGitErr("git clean", out, runErr)
		}
	}
	return nil
}

func GitBranches(
	ctx context.Context,
	dir, action, branchName, startPoint string,
	force bool,
) (GitBranchesResult, error) {
	cleanDir, err := requireGitRepoDir(ctx, dir)
	if err != nil {
		return GitBranchesResult{}, err
	}
	act := strings.ToLower(strings.TrimSpace(action))
	if act == "" {
		act = "list"
	}
	switch act {
	case "list":
		return listGitBranchesResult(ctx, cleanDir, "")
	case "checkout":
		return checkoutGitBranch(ctx, cleanDir, branchName)
	case "create":
		return createGitBranch(ctx, cleanDir, branchName, startPoint)
	case "delete":
		return deleteGitBranch(ctx, cleanDir, branchName, force)
	default:
		return GitBranchesResult{}, fmt.Errorf("unsupported git branch action %q", action)
	}
}

func GitStash(ctx context.Context, dir, action, message, ref string) (GitStashResult, error) {
	cleanDir, err := requireGitRepoDir(ctx, dir)
	if err != nil {
		return GitStashResult{}, err
	}
	act := strings.ToLower(strings.TrimSpace(action))
	if act == "" {
		act = "list"
	}
	switch act {
	case "list":
		return listGitStashesResult(ctx, cleanDir, "")
	case "push":
		return pushGitStash(ctx, cleanDir, message)
	case "pop":
		return applyOrDropGitStash(ctx, cleanDir, "pop", ref)
	case "drop":
		return applyOrDropGitStash(ctx, cleanDir, "drop", ref)
	default:
		return GitStashResult{}, fmt.Errorf("unsupported git stash action %q", action)
	}
}

func GitLogAndSync(ctx context.Context, dir, action string, limit int) (GitLogAndSyncResult, error) {
	cleanDir, err := requireGitRepoDir(ctx, dir)
	if err != nil {
		return GitLogAndSyncResult{}, err
	}
	act := strings.ToLower(strings.TrimSpace(action))
	if act == "" {
		act = "log"
	}
	switch act {
	case "log":
		return readGitCommitLog(ctx, cleanDir, limit)
	case "fetch":
		return runGitSyncCommand(ctx, cleanDir, "fetch", "--prune")
	case "pull":
		return runGitSyncCommand(ctx, cleanDir, "pull")
	case "push":
		return runGitSyncCommand(ctx, cleanDir, "push")
	case "repack":
		return runGitSyncCommand(ctx, cleanDir, "repack", "--geometric=2", "-d")
	default:
		return GitLogAndSyncResult{}, fmt.Errorf("unsupported git sync action %q", action)
	}
}

func requireGitRepoDir(ctx context.Context, dir string) (string, error) {
	cleanDir := strings.TrimSpace(dir)
	if cleanDir == "" || !isGitRepo(ctx, cleanDir) {
		return "", fmt.Errorf("directory is not a git repository: %s", cleanDir)
	}
	return cleanDir, nil
}

func wrapGitErr(op, out string, err error) error {
	if err == nil {
		return nil
	}
	trimmed := strings.TrimSpace(out)
	if trimmed == "" {
		return fmt.Errorf("%s failed: %w", op, err)
	}
	return fmt.Errorf("%s failed (%w): %s", op, err, trimmed)
}

func applyGitIndexPatch(ctx context.Context, dir, patch string, stage bool) error {
	payload := patch
	if !strings.HasSuffix(payload, "\n") {
		payload += "\n"
	}
	args := []string{"apply", "--cached", "--unidiff-zero", "-"}
	if !stage {
		args = []string{"apply", "--cached", "-R", "--unidiff-zero", "-"}
	}
	cmd := gitCommand(ctx, dir, args...)
	cmd.Stdin = strings.NewReader(payload)
	out, err := cmd.CombinedOutput()
	return wrapGitErr("git apply --cached", string(out), err)
}

func stageOrUnstageAll(ctx context.Context, dir string, stage bool) error {
	if stage {
		out, err := RunGit(ctx, dir, "add", "-A")
		return wrapGitErr("git add -A", out, err)
	}
	if hasGitHEAD(ctx, dir) {
		out, err := RunGit(ctx, dir, "reset", "HEAD", "--")
		return wrapGitErr("git reset HEAD", out, err)
	}
	out, err := RunGit(ctx, dir, "rm", "-r", "--cached", "--ignore-unmatch", "--", ".")
	return wrapGitErr("git rm --cached", out, err)
}

func discardAllWorkingChanges(ctx context.Context, dir string, includeUntracked bool) error {
	if hasGitHEAD(ctx, dir) {
		if out, err := RunGit(ctx, dir, "checkout", "--", "."); err != nil {
			return wrapGitErr("git checkout", out, err)
		}
	}
	if includeUntracked {
		if out, err := RunGit(ctx, dir, "clean", "-fd"); err != nil {
			return wrapGitErr("git clean", out, err)
		}
	}
	return nil
}

func filterTrackedGitPaths(ctx context.Context, dir string, relPaths []string) ([]string, error) {
	args := append([]string{"--literal-pathspecs", "-c", "core.quotepath=false", "ls-files", "-z", "--"}, relPaths...)
	out, err := RunGit(ctx, dir, args...)
	if err != nil {
		return nil, wrapGitErr("git ls-files", out, err)
	}
	var tracked []string
	for entry := range strings.SplitSeq(out, "\x00") {
		if entry != "" {
			tracked = append(tracked, entry)
		}
	}
	return tracked, nil
}

func validateGitRelPaths(repoDir string, rawPaths []string) ([]string, error) {
	if len(rawPaths) == 0 {
		return nil, errors.New("at least one path is required")
	}
	absRoot, err := evalWorkspaceRoot(repoDir)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(rawPaths))
	for _, raw := range rawPaths {
		trimmed := strings.TrimSpace(raw)
		if strings.ContainsRune(trimmed, '\x00') || strings.HasPrefix(trimmed, "-") {
			return nil, fmt.Errorf("invalid git path %q", raw)
		}
		cleaned, _, cleanErr := cleanWorkspaceRelPath(trimmed, false)
		if cleanErr != nil {
			return nil, cleanErr
		}
		candidate := filepath.Join(absRoot, cleaned)
		if !sourcePathAllowed(filepath.ToSlash(cleaned)) || !pathWithinRoot(absRoot, candidate) {
			return nil, fmt.Errorf("git path escapes repository root: %q", raw)
		}
		out = append(out, filepath.ToSlash(cleaned))
	}
	return out, nil
}

func firstNonEmptyLine(raw string) string {
	for line := range strings.SplitSeq(raw, "\n") {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
