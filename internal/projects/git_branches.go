package projects

import (
	"context"
	"fmt"
	"strconv"
	"strings"
)

const branchFields = 4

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
	if len(parts) < branchFields {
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
