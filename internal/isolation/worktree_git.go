package isolation

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func (m *WorktreeManager) removeGitWorktree(ctx context.Context, repoDir, resolvedTarget string, force bool) error {
	args := []string{"worktree", "remove"}
	if force {
		args = append(args, "--force")
	}
	args = append(args, resolvedTarget)
	out, err := m.runGit(ctx, repoDir, args...)
	if err != nil {
		return fmt.Errorf("git worktree remove failed: %w: %s", err, strings.TrimSpace(out))
	}
	return nil
}

func (m *WorktreeManager) buildListedWorktree(
	ctx context.Context,
	projectID, resolvedRepo, resolvedProjDir string,
	entry porcelainWorktree,
) (WorktreeInfo, bool) {
	if entry.path == "" || entry.bare {
		return WorktreeInfo{}, false
	}
	resolvedPath := sandbox.ResolveWithExistingAncestor(filepath.Clean(entry.path))
	isMain := resolvedPath == resolvedRepo
	if !isMain && !sandbox.IsStrictChildPath(resolvedProjDir, resolvedPath) {
		return WorktreeInfo{}, false
	}
	id := filepath.Base(resolvedPath)
	if isMain {
		id = "main"
	}
	branch := entry.branch
	if entry.detached && branch == "" {
		branch = "detached"
	}
	return WorktreeInfo{
		ID:        id,
		ProjectID: projectID,
		Path:      resolvedPath,
		Branch:    branch,
		HeadSHA:   entry.headSHA,
		IsMain:    isMain,
		Dirty:     m.isDirty(ctx, resolvedPath),
	}, true
}

func (m *WorktreeManager) validateRepoDir(repoDir string) (string, error) {
	if strings.ContainsAny(repoDir, "\x00\r\n") {
		return "", errors.New("invalid repo directory: control characters rejected")
	}
	trimmed := strings.TrimSpace(repoDir)
	if trimmed == "" {
		return "", errors.New("project directory is required")
	}
	clean := filepath.Clean(trimmed)
	if err := sandbox.ValidateGrantPath(clean, m.userHome); err != nil {
		return "", err
	}
	info, err := os.Stat(clean)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", fmt.Errorf("project directory is not a directory: %s", clean)
	}
	return clean, nil
}

func (m *WorktreeManager) hasGitHEAD(ctx context.Context, dir string) bool {
	_, err := m.runGit(ctx, dir, "rev-parse", "--verify", "HEAD")
	return err == nil
}

func (m *WorktreeManager) branchExists(ctx context.Context, dir, branch string) bool {
	_, err := m.runGit(ctx, dir, "show-ref", "--verify", "--quiet", "refs/heads/"+branch)
	return err == nil
}

func (m *WorktreeManager) headSHA(ctx context.Context, dir string) string {
	out, err := m.runGit(ctx, dir, "rev-parse", "HEAD")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

func (m *WorktreeManager) currentBranch(ctx context.Context, dir, fallback string) string {
	out, err := m.runGit(ctx, dir, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return fallback
	}
	branch := strings.TrimSpace(out)
	if branch == "" {
		return fallback
	}
	return branch
}

func (m *WorktreeManager) isDirty(ctx context.Context, dir string) bool {
	out, err := m.runGit(ctx, dir, "status", "--porcelain")
	if err != nil {
		return false
	}
	return strings.TrimSpace(out) != ""
}

func parsePorcelainWorktrees(raw string) []porcelainWorktree {
	var out []porcelainWorktree
	var cur *porcelainWorktree
	for line := range strings.SplitSeq(raw, "\n") {
		trimmed := strings.TrimRight(line, "\r")
		if trimmed == "" {
			if cur != nil {
				out = append(out, *cur)
				cur = nil
			}
			continue
		}
		cur = applyPorcelainLine(cur, trimmed)
	}
	if cur != nil {
		out = append(out, *cur)
	}
	return out
}

func applyPorcelainLine(cur *porcelainWorktree, line string) *porcelainWorktree {
	if path, ok := strings.CutPrefix(line, "worktree "); ok {
		return &porcelainWorktree{path: strings.TrimSpace(path)}
	}
	if cur == nil {
		return nil
	}
	if sha, ok := strings.CutPrefix(line, "HEAD "); ok {
		cur.headSHA = strings.TrimSpace(sha)
		return cur
	}
	if ref, ok := strings.CutPrefix(line, "branch "); ok {
		cur.branch = strings.TrimPrefix(strings.TrimSpace(ref), "refs/heads/")
		return cur
	}
	if line == "detached" {
		cur.detached = true
		return cur
	}
	if line == "bare" {
		cur.bare = true
	}
	return cur
}
