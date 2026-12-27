package isolation

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func (m *WorktreeManager) resolveDeleteByID(parsed parsedDeleteSpec, projDir string) (string, string, error) {
	rawTarget := filepath.Join(projDir, parsed.worktreeID)
	resolvedTarget, err := m.verifyWorktreeTarget(rawTarget, projDir)
	if err != nil {
		return "", "", err
	}
	if parsed.rawPath == "" {
		return parsed.worktreeID, resolvedTarget, nil
	}
	resolvedArg, pErr := m.verifyWorktreeTarget(parsed.rawPath, projDir)
	if pErr != nil {
		return "", "", pErr
	}
	if resolvedArg != resolvedTarget {
		return "", "", errors.New("invalid path: does not match worktree_id")
	}
	return parsed.worktreeID, resolvedTarget, nil
}

func (m *WorktreeManager) resolveDeleteByPath(rawPath, projDir string) (string, string, error) {
	resolvedProjDir := sandbox.ResolveWithExistingAncestor(projDir)
	resolvedTarget, err := m.verifyWorktreeTarget(rawPath, projDir)
	if err != nil {
		return "", "", err
	}
	if filepath.Dir(resolvedTarget) != resolvedProjDir {
		return "", "", errors.New("invalid worktree path: must be a direct worktree directory")
	}
	wtID := filepath.Base(resolvedTarget)
	if wtID == "main" || wtID == "." || wtID == ".." {
		return "", "", errors.New("cannot delete main worktree")
	}
	return wtID, resolvedTarget, nil
}

func (m *WorktreeManager) addGitWorktree(ctx context.Context, parsed parsedCreateSpec, resolvedTarget string) error {
	out, err := m.runGit(ctx, parsed.repoDir, "worktree", "add", "-b", parsed.branch, resolvedTarget, parsed.baseRef)
	if err == nil {
		return nil
	}
	if parsed.explicit && m.branchExists(ctx, parsed.repoDir, parsed.branch) {
		out2, err2 := m.runGit(ctx, parsed.repoDir, "worktree", "add", resolvedTarget, parsed.branch)
		if err2 == nil {
			return nil
		}
		return fmt.Errorf("git worktree add failed: %w: %s", err2, strings.TrimSpace(out2))
	}
	return fmt.Errorf("git worktree add failed: %w: %s", err, strings.TrimSpace(out))
}

func (m *WorktreeManager) projectWorktreesDir(projectID string) (string, error) {
	worktreesRoot := m.WorktreesRoot()
	projDir := filepath.Join(worktreesRoot, projectID)
	if _, err := m.verifyContainedPath(projDir, worktreesRoot); err != nil {
		return "", err
	}
	return projDir, nil
}

func (m *WorktreeManager) ensureProjectWorktreesDir(projectID string) (string, error) {
	projDir, err := m.projectWorktreesDir(projectID)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(projDir, 0o700); err != nil {
		return "", fmt.Errorf("create worktree dir: %w", err)
	}
	if _, err := m.verifyContainedPath(projDir, m.WorktreesRoot()); err != nil {
		return "", err
	}
	return projDir, nil
}

func (m *WorktreeManager) verifyWorktreeTarget(targetPath, projDir string) (string, error) {
	resolvedInProj, err := m.verifyContainedPath(targetPath, projDir)
	if err != nil {
		return "", err
	}
	if _, err := m.verifyContainedPath(resolvedInProj, m.WorktreesRoot()); err != nil {
		return "", err
	}
	return resolvedInProj, nil
}

func (m *WorktreeManager) verifyContainedPath(target, base string) (string, error) {
	if strings.ContainsAny(target, "\x00\r\n") {
		return "", errors.New("invalid worktree path: control characters rejected")
	}
	cleanBase := filepath.Clean(base)
	resolvedBase := sandbox.ResolveWithExistingAncestor(cleanBase)
	cleanTarget := filepath.Clean(target)
	if err := sandbox.ValidateGrantPath(cleanTarget, m.userHome); err != nil {
		return "", err
	}
	matchedBase, ok := matchContainedBase(cleanTarget, cleanBase, resolvedBase)
	if !ok {
		return "", fmt.Errorf("invalid worktree path: escapes sandbox worktrees root")
	}
	if err := sandbox.CheckChildPath(matchedBase, cleanTarget); err != nil && !os.IsNotExist(err) {
		return "", fmt.Errorf("invalid worktree path: %w", err)
	}
	resolvedTarget := sandbox.ResolveWithExistingAncestor(cleanTarget)
	if err := sandbox.ValidateGrantPath(resolvedTarget, m.userHome); err != nil {
		return "", err
	}
	if !sandbox.IsStrictChildPath(resolvedBase, resolvedTarget) {
		return "", fmt.Errorf("invalid worktree path: symlink escapes sandbox worktrees root")
	}
	return resolvedTarget, nil
}

func matchContainedBase(cleanTarget, cleanBase, resolvedBase string) (string, bool) {
	if sandbox.IsStrictChildPath(cleanBase, cleanTarget) {
		return cleanBase, true
	}
	if resolvedBase != cleanBase && sandbox.IsStrictChildPath(resolvedBase, cleanTarget) {
		return resolvedBase, true
	}
	return "", false
}

func (m *WorktreeManager) parseWorktreeName(projectID, raw string) (string, error) {
	if strings.ContainsAny(raw, "\x00\r\n") {
		return "", errors.New("invalid worktree name: control characters rejected")
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fmt.Sprintf("wt-%d", time.Now().UTC().UnixNano()), nil
	}
	if strings.Contains(trimmed, "..") || strings.ContainsAny(trimmed, `/\`) || strings.HasPrefix(trimmed, ".") {
		return "", errors.New("invalid worktree name: path traversal rejected")
	}
	probe := filepath.Join(m.WorktreesRoot(), projectID, trimmed)
	if err := sandbox.ValidateGrantPath(probe, m.userHome); err != nil {
		return "", err
	}
	slug := slugifyWorktreeName(trimmed)
	if slug == "" || slug == "main" {
		return "", errors.New("invalid worktree name")
	}
	if err := sandbox.ValidateGrantPath(filepath.Join(m.WorktreesRoot(), projectID, slug), m.userHome); err != nil {
		return "", err
	}
	return slug, nil
}

func (spec WorktreeDeleteSpec) checkTarget(repoDir, wtID, resolvedTarget string) error {
	if resolvedTarget == sandbox.ResolveWithExistingAncestor(repoDir) {
		return errors.New("cannot delete main worktree")
	}
	for _, path := range spec.ProtectedPaths {
		resolved := sandbox.ResolveWithExistingAncestor(path)
		if resolvedTarget == resolved || sandbox.IsStrictChildPath(resolvedTarget, resolved) {
			return ErrWorktreeInUse
		}
	}
	if spec.SessionBranch != "" && spec.SessionBranch != "solir/"+wtID {
		return errors.New("worktree branch does not belong to session")
	}
	if _, statErr := os.Lstat(resolvedTarget); statErr != nil {
		if os.IsNotExist(statErr) {
			return fmt.Errorf("worktree %q not found: %w", wtID, os.ErrNotExist)
		}
		return statErr
	}
	return nil
}
