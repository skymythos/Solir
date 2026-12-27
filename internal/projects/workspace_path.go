package projects

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// workspaceScope is a parsed, closed-set workspace scope produced once at L0 entrypoints.
type workspaceScope string

const (
	scopeInputs    workspaceScope = "inputs"
	scopeArtifacts workspaceScope = "artifacts"
	scopeProject   workspaceScope = "project"
)

func parseWorkspaceScope(raw string) (workspaceScope, error) {
	switch workspaceScope(raw) {
	case scopeInputs, scopeArtifacts, scopeProject:
		return workspaceScope(raw), nil
	default:
		return "", fmt.Errorf("invalid workspace scope %q", raw)
	}
}

func formatRevision(info os.FileInfo) string {
	if info == nil || info.IsDir() {
		return ""
	}
	return fmt.Sprintf("%d:%d", info.ModTime().UnixNano(), info.Size())
}

func (m *Manager) resolveScopeRoot(projectID string, scope workspaceScope, sessionID string) (string, error) {
	switch scope {
	case scopeInputs, scopeArtifacts:
		return m.workspaceScopeDir(projectID, string(scope)), nil
	case scopeProject:
		if m.resolveDir == nil {
			return "", errors.New("project directory is not configured")
		}
		return m.resolveDir(projectID, sessionID)
	default:
		return "", errors.New("invalid workspace scope")
	}
}

func (m *Manager) resolveWorkspacePath(projectID string, scope workspaceScope, sessionID, trimmedRelPath string, allowEmpty bool) (rootAbs, targetAbs, cleanRel string, err error) {
	root, err := m.resolveScopeRoot(projectID, scope, sessionID)
	if err != nil {
		return "", "", "", err
	}
	evalRoot, err := evalWorkspaceRoot(root)
	if err != nil {
		return "", "", "", err
	}

	cleaned, isEmpty, err := cleanWorkspaceRelPath(trimmedRelPath, allowEmpty)
	if err != nil {
		return "", "", "", err
	}
	if isEmpty {
		return evalRoot, evalRoot, "", nil
	}

	if scope == scopeProject && !sourcePathAllowed(filepath.ToSlash(cleaned)) {
		return "", "", "", errors.New("protected workspace path")
	}
	candidate := filepath.Join(evalRoot, cleaned)
	if !pathWithinRoot(evalRoot, candidate) {
		return "", "", "", fmt.Errorf("path escapes workspace root: %q", trimmedRelPath)
	}
	if err := verifySymlinkAncestors(evalRoot, candidate); err != nil {
		return "", "", "", err
	}
	return evalRoot, candidate, filepath.ToSlash(cleaned), nil
}

func evalWorkspaceRoot(root string) (string, error) {
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	if resolved, rErr := filepath.EvalSymlinks(absRoot); rErr == nil {
		return resolved, nil
	}
	return absRoot, nil
}

func cleanWorkspaceRelPath(trimmed string, allowEmpty bool) (cleaned string, isEmpty bool, err error) {
	if trimmed == "" {
		if allowEmpty {
			return "", true, nil
		}
		return "", false, fmt.Errorf("invalid relative file path %q", trimmed)
	}
	if filepath.IsAbs(trimmed) || strings.ContainsRune(trimmed, '\\') {
		return "", false, fmt.Errorf("invalid relative file path %q", trimmed)
	}
	cleaned = filepath.Clean(trimmed)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) || strings.HasPrefix(cleaned, "../") {
		return "", false, fmt.Errorf("path traversal rejected: %q", trimmed)
	}
	return cleaned, false, nil
}

func pathWithinRoot(rootAbs, targetAbs string) bool {
	rel, err := filepath.Rel(rootAbs, targetAbs)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}

func verifySymlinkAncestors(evalRoot, candidate string) error {
	// Walk upward until we hit an existing path, then verify EvalSymlinks stays within evalRoot.
	cur := candidate
	for {
		if _, err := os.Lstat(cur); err == nil {
			resolved, rErr := filepath.EvalSymlinks(cur)
			if rErr != nil {
				return rErr
			}
			if resolved != cur || !pathWithinRoot(evalRoot, resolved) {
				return fmt.Errorf("symlink escapes workspace root: %q", candidate)
			}
			return nil
		}
		parent := filepath.Dir(cur)
		if parent == cur || len(parent) < len(evalRoot) {
			return nil
		}
		cur = parent
	}
}
