package projects

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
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

func GitCommit(ctx context.Context, dir, message string, amend bool) (GitCommitResult, error) {
	cleanDir, err := requireGitRepoDir(ctx, dir)
	if err != nil {
		return GitCommitResult{}, err
	}
	msg := strings.TrimSpace(message)
	if msg == "" {
		return GitCommitResult{}, errors.New("commit message is required")
	}
	args := []string{"commit", "-m", msg}
	if amend {
		args = []string{"commit", "--amend", "-m", msg}
	}
	out, runErr := RunGit(ctx, cleanDir, args...)
	if runErr != nil {
		return GitCommitResult{}, wrapGitErr("git commit", out, runErr)
	}
	summary := firstNonEmptyLine(out)
	if summary == "" {
		summary = msg
	}
	return GitCommitResult{
		CommitSHA: ResolveGitHead(ctx, cleanDir),
		Summary:   summary,
	}, nil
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
		if len(fields) >= 2 {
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
		parts := strings.SplitN(line, " ", 9)
		if len(parts) < 9 {
			return GitFileStatus{}, false
		}
		staged, unstaged := splitXYCodes(parts[1])
		return GitFileStatus{Path: parts[8], StagedCode: staged, UnstagedCode: unstaged}, true
	case strings.HasPrefix(line, "2 "):
		parts := strings.SplitN(line, " ", 10)
		if len(parts) < 10 {
			return GitFileStatus{}, false
		}
		path, _, _ := strings.Cut(parts[9], "\t")
		staged, unstaged := splitXYCodes(parts[1])
		return GitFileStatus{Path: path, StagedCode: staged, UnstagedCode: unstaged}, true
	case strings.HasPrefix(line, "u "):
		parts := strings.SplitN(line, " ", 11)
		if len(parts) < 11 {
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
	if len(xy) >= 2 && xy[1] != '.' {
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
		if len(parts) < 3 {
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

func validateGitRefName(raw, fieldName string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" {
		return "", fmt.Errorf("%s is required", fieldName)
	}
	if strings.HasPrefix(name, "-") || strings.Contains(name, "..") || strings.ContainsAny(name, " \t\r\n\x00~^:?*[\\") {
		return "", fmt.Errorf("invalid %s %q", fieldName, raw)
	}
	return name, nil
}

func validateOptionalStashRef(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if strings.HasPrefix(trimmed, "-") || !strings.HasPrefix(trimmed, "stash@{") || !strings.HasSuffix(trimmed, "}") {
		return "", fmt.Errorf("invalid stash ref %q", raw)
	}
	inner := trimmed[len("stash@{") : len(trimmed)-1]
	if _, err := strconv.Atoi(inner); err != nil {
		return "", fmt.Errorf("invalid stash ref %q", raw)
	}
	return trimmed, nil
}

func listGitBranchesResult(ctx context.Context, dir, detail string) (GitBranchesResult, error) {
	out, err := RunGit(ctx, dir, "for-each-ref", "--format=%(HEAD)\t%(refname:short)\t%(upstream:short)\t%(objectname:short)", "refs/heads")
	if err != nil {
		return GitBranchesResult{}, wrapGitErr("git for-each-ref", out, err)
	}
	hasHead := hasGitHEAD(ctx, dir)
	mergedSet := collectMergedBranchSet(ctx, dir, hasHead)
	current := ""
	branches := make([]GitBranchInfo, 0)
	for line := range strings.SplitSeq(strings.TrimRight(out, "\r\n"), "\n") {
		info, ok := parseBranchRefLine(ctx, dir, line, hasHead, mergedSet)
		if !ok {
			continue
		}
		if info.Current {
			current = info.Name
		}
		branches = append(branches, info)
	}
	if current == "" {
		current = currentGitBranch(ctx, dir)
	}
	return GitBranchesResult{
		CurrentBranch: current,
		Branches:      branches,
		Detail:        detail,
	}, nil
}

func collectMergedBranchSet(ctx context.Context, dir string, hasHead bool) map[string]bool {
	merged := make(map[string]bool)
	if !hasHead {
		return merged
	}
	out, err := RunGit(ctx, dir, "branch", "--merged", "HEAD", "--format=%(refname:short)")
	if err != nil {
		return merged
	}
	for _, name := range parseNonEmptyLines(out) {
		merged[name] = true
	}
	return merged
}

func parseBranchRefLine(
	ctx context.Context,
	dir, line string,
	hasHead bool,
	mergedSet map[string]bool,
) (GitBranchInfo, bool) {
	if strings.TrimSpace(line) == "" {
		return GitBranchInfo{}, false
	}
	parts := strings.Split(strings.TrimSuffix(line, "\r"), "\t")
	if len(parts) < 4 {
		return GitBranchInfo{}, false
	}
	isCurrent := strings.TrimSpace(parts[0]) == "*"
	name := strings.TrimSpace(parts[1])
	if name == "" {
		return GitBranchInfo{}, false
	}
	unmerged := 0
	if hasHead && !isCurrent {
		unmerged = countBranchUnmergedRevs(ctx, dir, name)
	}
	return GitBranchInfo{
		Name:            name,
		Current:         isCurrent,
		Upstream:        strings.TrimSpace(parts[2]),
		HeadSHA:         strings.TrimSpace(parts[3]),
		Merged:          mergedSet[name] || unmerged == 0,
		UnmergedCommits: unmerged,
	}, true
}

func countBranchUnmergedRevs(ctx context.Context, dir, branchName string) int {
	out, err := RunGit(ctx, dir, "rev-list", "--count", "HEAD.."+branchName)
	if err != nil {
		return 0
	}
	n, err := strconv.Atoi(strings.TrimSpace(out))
	if err != nil || n < 0 {
		return 0
	}
	return n
}

func checkoutGitBranch(ctx context.Context, dir, branchName string) (GitBranchesResult, error) {
	name, err := validateGitRefName(branchName, "branch_name")
	if err != nil {
		return GitBranchesResult{}, err
	}
	if out, runErr := RunGit(ctx, dir, "checkout", name); runErr != nil {
		return GitBranchesResult{}, wrapGitErr("git checkout", out, runErr)
	}
	return listGitBranchesResult(ctx, dir, fmt.Sprintf("checked out branch %s", name))
}

func createGitBranch(ctx context.Context, dir, branchName, startPoint string) (GitBranchesResult, error) {
	name, err := validateGitRefName(branchName, "branch_name")
	if err != nil {
		return GitBranchesResult{}, err
	}
	args := []string{"checkout", "-b", name}
	if strings.TrimSpace(startPoint) != "" {
		cleanStart, startErr := validateGitRefName(startPoint, "start_point")
		if startErr != nil {
			return GitBranchesResult{}, startErr
		}
		args = append(args, cleanStart)
	}
	if out, runErr := RunGit(ctx, dir, args...); runErr != nil {
		return GitBranchesResult{}, wrapGitErr("git checkout -b", out, runErr)
	}
	return listGitBranchesResult(ctx, dir, fmt.Sprintf("created and checked out branch %s", name))
}

func deleteGitBranch(ctx context.Context, dir, branchName string, force bool) (GitBranchesResult, error) {
	name, err := validateGitRefName(branchName, "branch_name")
	if err != nil {
		return GitBranchesResult{}, err
	}
	if _, verifyErr := RunGit(ctx, dir, "show-ref", "--verify", "--quiet", "refs/heads/"+name); verifyErr != nil {
		return GitBranchesResult{}, fmt.Errorf("branch %q not found", name)
	}
	if currentGitBranch(ctx, dir) == name {
		return GitBranchesResult{}, fmt.Errorf("cannot delete current branch %q", name)
	}
	if !force {
		return deleteGitBranchGuarded(ctx, dir, name)
	}
	if out, delErr := RunGit(ctx, dir, "branch", "-D", name); delErr != nil {
		return GitBranchesResult{}, wrapGitErr("git branch -D", out, delErr)
	}
	return listGitBranchesResult(ctx, dir, fmt.Sprintf("force-deleted branch %s", name))
}

func deleteGitBranchGuarded(ctx context.Context, dir, name string) (GitBranchesResult, error) {
	revCount, cherryUnmerged, err := checkBranchUnmergedWork(ctx, dir, name)
	if err != nil {
		return GitBranchesResult{}, err
	}
	if revCount > 0 || cherryUnmerged > 0 {
		detail := fmt.Sprintf("refused deleting branch %q: %d unmerged commit(s) (%d unapplied patch(es))", name, revCount, cherryUnmerged)
		res, listErr := listGitBranchesResult(ctx, dir, detail)
		res.RefusedUnmergedWork = true
		return res, listErr
	}
	out, delErr := RunGit(ctx, dir, "branch", "-d", name)
	if delErr != nil {
		if strings.Contains(strings.ToLower(out), "not fully merged") {
			res, listErr := listGitBranchesResult(ctx, dir, strings.TrimSpace(out))
			res.RefusedUnmergedWork = true
			return res, listErr
		}
		return GitBranchesResult{}, wrapGitErr("git branch -d", out, delErr)
	}
	return listGitBranchesResult(ctx, dir, fmt.Sprintf("deleted branch %s", name))
}

func checkBranchUnmergedWork(ctx context.Context, dir, branchName string) (int, int, error) {
	revOut, revErr := RunGit(ctx, dir, "rev-list", "--count", "HEAD.."+branchName)
	if revErr != nil {
		return 0, 0, wrapGitErr("git rev-list", revOut, revErr)
	}
	revCount, parseErr := strconv.Atoi(strings.TrimSpace(revOut))
	if parseErr != nil {
		return 0, 0, fmt.Errorf("parse rev-list count %q: %w", strings.TrimSpace(revOut), parseErr)
	}
	cherryOut, cherryErr := RunGit(ctx, dir, "cherry", "HEAD", branchName)
	if cherryErr != nil {
		return 0, 0, wrapGitErr("git cherry", cherryOut, cherryErr)
	}
	cherryUnmerged := 0
	for _, line := range parseNonEmptyLines(cherryOut) {
		if strings.HasPrefix(line, "+") {
			cherryUnmerged++
		}
	}
	return revCount, cherryUnmerged, nil
}

func listGitStashesResult(ctx context.Context, dir, detail string) (GitStashResult, error) {
	out, err := RunGit(ctx, dir, "stash", "list", "--format=%gd\x1f%gs\x1f%aI")
	if err != nil {
		return GitStashResult{}, wrapGitErr("git stash list", out, err)
	}
	entries := make([]GitStashEntry, 0)
	for line := range strings.SplitSeq(strings.TrimRight(out, "\r\n"), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		parts := strings.Split(strings.TrimSuffix(line, "\r"), "\x1f")
		if len(parts) < 3 {
			continue
		}
		entries = append(entries, GitStashEntry{
			Ref:       strings.TrimSpace(parts[0]),
			Message:   strings.TrimSpace(parts[1]),
			CreatedAt: strings.TrimSpace(parts[2]),
		})
	}
	return GitStashResult{Entries: entries, Detail: detail}, nil
}

func pushGitStash(ctx context.Context, dir, message string) (GitStashResult, error) {
	args := []string{"stash", "push", "-u"}
	if msg := strings.TrimSpace(message); msg != "" {
		args = append(args, "-m", msg)
	}
	out, err := RunGit(ctx, dir, args...)
	if err != nil {
		return GitStashResult{}, wrapGitErr("git stash push", out, err)
	}
	return listGitStashesResult(ctx, dir, strings.TrimSpace(out))
}

func applyOrDropGitStash(ctx context.Context, dir, subcmd, ref string) (GitStashResult, error) {
	cleanRef, err := validateOptionalStashRef(ref)
	if err != nil {
		return GitStashResult{}, err
	}
	args := []string{"stash", subcmd}
	if cleanRef != "" {
		args = append(args, cleanRef)
	}
	out, runErr := RunGit(ctx, dir, args...)
	if runErr != nil {
		return GitStashResult{}, wrapGitErr("git stash "+subcmd, out, runErr)
	}
	return listGitStashesResult(ctx, dir, strings.TrimSpace(out))
}

func readGitCommitLog(ctx context.Context, dir string, limit int) (GitLogAndSyncResult, error) {
	if !hasGitHEAD(ctx, dir) {
		return GitLogAndSyncResult{Commits: []GitCommitEntry{}, Detail: "no commits yet"}, nil
	}
	bounded := clampGitLogLimit(limit)
	out, err := RunGit(ctx, dir, "log", "-n", strconv.Itoa(bounded), "--format=%H\x1f%h\x1f%s\x1f%an\x1f%aI")
	if err != nil {
		return GitLogAndSyncResult{}, wrapGitErr("git log", out, err)
	}
	commits := make([]GitCommitEntry, 0)
	for line := range strings.SplitSeq(strings.TrimRight(out, "\r\n"), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		parts := strings.Split(strings.TrimSuffix(line, "\r"), "\x1f")
		if len(parts) < 5 {
			continue
		}
		commits = append(commits, GitCommitEntry{
			SHA:        parts[0],
			ShortSHA:   parts[1],
			Subject:    parts[2],
			Author:     parts[3],
			AuthoredAt: parts[4],
		})
	}
	return GitLogAndSyncResult{Commits: commits}, nil
}

func clampGitLogLimit(limit int) int {
	if limit <= 0 {
		return defaultGitLogLimit
	}
	if limit > maxGitLogLimit {
		return maxGitLogLimit
	}
	return limit
}

func runGitSyncCommand(ctx context.Context, dir, command string, args ...string) (GitLogAndSyncResult, error) {
	out, err := RunGit(ctx, dir, append([]string{command}, args...)...)
	if err != nil {
		return GitLogAndSyncResult{}, wrapGitErr("git "+command, out, err)
	}
	detail := strings.TrimSpace(out)
	if detail == "" {
		detail = fmt.Sprintf("git %s completed", command)
	}
	return GitLogAndSyncResult{Detail: detail}, nil
}

func firstNonEmptyLine(raw string) string {
	for line := range strings.SplitSeq(raw, "\n") {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
