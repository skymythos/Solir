package isolation

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

const (
	maxWorktreeInputBytes = 64
	maxWorktreeSlugBytes  = 48
)

func (m *WorktreeManager) parseDeleteSpec(spec WorktreeDeleteSpec) (parsedDeleteSpec, error) {
	pid, err := parseSafeSegment(spec.ProjectID, "project_id")
	if err != nil {
		return parsedDeleteSpec{}, err
	}
	repoDir, err := m.validateRepoDir(spec.RepoDir)
	if err != nil {
		return parsedDeleteSpec{}, err
	}
	rawID := strings.TrimSpace(spec.WorktreeID)
	rawPath := strings.TrimSpace(spec.Path)
	if rawID == "" && rawPath == "" {
		return parsedDeleteSpec{}, errors.New("worktree_id or path is required")
	}
	if rawID == "main" {
		return parsedDeleteSpec{}, errors.New("cannot delete main worktree")
	}
	if rawID != "" {
		if _, err := parseSafeSegment(rawID, "worktree_id"); err != nil {
			return parsedDeleteSpec{}, err
		}
	}
	if strings.ContainsAny(rawPath, "\x00\r\n") {
		return parsedDeleteSpec{}, errors.New("invalid path: control characters rejected")
	}
	return parsedDeleteSpec{
		projectID:  pid,
		repoDir:    repoDir,
		worktreeID: rawID,
		rawPath:    rawPath,
		force:      spec.Force,
	}, nil
}

func (m *WorktreeManager) resolveDeleteTarget(parsed parsedDeleteSpec, projDir string) (string, string, error) {
	if parsed.worktreeID != "" {
		return m.resolveDeleteByID(parsed, projDir)
	}
	return m.resolveDeleteByPath(parsed.rawPath, projDir)
}

func parseSafeSegment(raw, label string) (string, error) {
	if strings.ContainsAny(raw, "\x00\r\n") {
		return "", fmt.Errorf("invalid %s: control characters rejected", label)
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("%s is required", label)
	}
	if strings.Contains(trimmed, "..") || strings.ContainsAny(trimmed, `/\`) || strings.HasPrefix(trimmed, ".") {
		return "", fmt.Errorf("invalid %s: path traversal rejected", label)
	}
	if len(trimmed) > maxWorktreeInputBytes {
		return "", fmt.Errorf("invalid %s: exceeds max length", label)
	}
	for _, r := range trimmed {
		if !isSafeIdentRune(r) {
			return "", fmt.Errorf("invalid %s: unsupported character", label)
		}
	}
	return trimmed, nil
}

func isSafeIdentRune(r rune) bool {
	if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
		return true
	}
	return r == '-' || r == '_' || r == '.'
}

func slugifyWorktreeName(raw string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(raw) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			prevDash = false
		} else if !prevDash && b.Len() > 0 {
			b.WriteByte('-')
			prevDash = true
		}
		if b.Len() >= maxWorktreeSlugBytes {
			break
		}
	}
	return strings.Trim(b.String(), "-")
}

func parseGitRef(raw, fallback, label string) (string, error) {
	if strings.ContainsAny(raw, "\x00\r\n") {
		return "", fmt.Errorf("invalid %s: control characters rejected", label)
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback, nil
	}
	if hasUnsafeGitRefSyntax(trimmed) {
		return "", fmt.Errorf("invalid %s: unsafe git ref", label)
	}
	return trimmed, nil
}

func hasUnsafeGitRefSyntax(ref string) bool {
	if strings.HasPrefix(ref, "-") || strings.HasPrefix(ref, "/") || strings.HasSuffix(ref, "/") {
		return true
	}
	if strings.HasSuffix(ref, ".") || strings.HasSuffix(ref, ".lock") {
		return true
	}
	if strings.Contains(ref, "..") || strings.Contains(ref, "@{") || strings.Contains(ref, "//") {
		return true
	}
	return strings.ContainsAny(ref, " \t~^:?*[\\")
}

func (m *WorktreeManager) isGitRepo(ctx context.Context, dir string) bool {
	out, err := m.runGit(ctx, dir, "rev-parse", "--is-inside-work-tree")
	return err == nil && strings.TrimSpace(out) == "true"
}
