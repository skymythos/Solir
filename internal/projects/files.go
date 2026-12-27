package projects

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	maxWorkspaceListEntries = 4000
	defaultMaxReadBytes     = 2 << 20 // 2 MiB
)

// ErrRevisionConflict indicates a write attempted against a stale file revision.
var ErrRevisionConflict = errors.New("file revision conflict")

var skippedWorkspaceDirs = map[string]struct{}{
	".git":         {},
	"node_modules": {},
	".build":       {},
	"dist":         {},
	"target":       {},
	".next":        {},
	".nuxt":        {},
	".venv":        {},
	"__pycache__":  {},
	".worktree":    {},
	".pnpm-store":  {},
	".DS_Store":    {},
}

// ListWorkspaceFiles returns directories and files under the requested workspace scope.
func (m *Manager) ListWorkspaceFiles(projectID, scope, sessionID string) ([]SessionFileEntry, bool, string, error) {
	parsedScope, err := parseWorkspaceScope(scope)
	if err != nil {
		return nil, false, "", err
	}
	rootAbs, _, _, err := m.resolveWorkspacePath(projectID, parsedScope, strings.TrimSpace(sessionID), "", true)
	if err != nil {
		return nil, false, "", err
	}
	info, err := os.Stat(rootAbs)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) && (parsedScope == scopeInputs || parsedScope == scopeArtifacts) {
			return []SessionFileEntry{}, false, rootAbs, nil
		}
		return nil, false, rootAbs, err
	}
	if !info.IsDir() {
		return nil, false, rootAbs, fmt.Errorf("workspace root is not a directory: %s", rootAbs)
	}

	entries, truncated, err := m.walkScopeEntries(rootAbs, string(parsedScope), true)
	return entries, truncated, rootAbs, err
}

func (m *Manager) walkScopeEntries(rootAbs, scope string, includeDirs bool) ([]SessionFileEntry, bool, error) {
	entries := []SessionFileEntry{}
	truncated := false
	skipSpecial := scope == "project" || scope == "worktree"
	stopWalk := errors.New("max entries reached")

	err := filepath.WalkDir(rootAbs, func(p string, d fs.DirEntry, wErr error) error {
		if wErr != nil || p == rootAbs {
			return nil
		}
		if skip, errAction := filterWalkEntry(d, skipSpecial, includeDirs); skip {
			return errAction
		}
		entry, ok := buildSessionFileEntry(rootAbs, p, scope, d)
		if !ok {
			return nil
		}
		entries = append(entries, entry)
		if len(entries) >= maxWorkspaceListEntries {
			truncated = true
			return stopWalk
		}
		return nil
	})
	if err != nil && !errors.Is(err, stopWalk) {
		return nil, false, err
	}

	sortWorkspaceEntries(entries)
	return entries, truncated, nil
}

func filterWalkEntry(d fs.DirEntry, skipSpecial, includeDirs bool) (bool, error) {
	name := d.Name()
	if d.Type()&os.ModeSymlink != 0 || (skipSpecial && !sourcePathAllowed(name)) {
		if d.IsDir() {
			return true, filepath.SkipDir
		}
		return true, nil
	}
	if d.IsDir() {
		if skipSpecial {
			if _, skip := skippedWorkspaceDirs[name]; skip {
				return true, filepath.SkipDir
			}
		}
		return !includeDirs, nil
	}
	return name == ".DS_Store", nil
}

func buildSessionFileEntry(rootAbs, p, scope string, d fs.DirEntry) (SessionFileEntry, bool) {
	rel, rErr := filepath.Rel(rootAbs, p)
	if rErr != nil {
		return SessionFileEntry{}, false
	}
	fInfo, iErr := d.Info()
	if iErr != nil {
		return SessionFileEntry{}, false
	}
	slashRel := filepath.ToSlash(rel)
	if d.IsDir() {
		return SessionFileEntry{
			Scope:     scope,
			Path:      slashRel,
			Name:      d.Name(),
			Kind:      "directory",
			UpdatedAt: fInfo.ModTime().UTC(),
		}, true
	}
	mediaType, isText := detectFileMetaFromPath(slashRel, p, fInfo.Size())
	return workspaceEntry(scope, slashRel, fInfo, mediaType, isText), true
}

func sortWorkspaceEntries(entries []SessionFileEntry) {
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].Scope != entries[j].Scope {
			return entries[i].Scope < entries[j].Scope
		}
		if entries[i].Kind != entries[j].Kind {
			return entries[i].Kind == "directory"
		}
		return entries[i].Path < entries[j].Path
	})
}

// WriteWorkspaceFile atomically writes data to a jailed workspace path with optional optimistic revision checking.
func (m *Manager) WriteWorkspaceFile(projectID, scope, sessionID, relPath string, data []byte, expectedRevision string) (SessionFileEntry, error) {
	parsedScope, err := parseWorkspaceScope(scope)
	if err != nil {
		return SessionFileEntry{}, err
	}
	return m.writeWorkspaceFileValidated(projectID, parsedScope, strings.TrimSpace(sessionID), strings.TrimSpace(relPath), data, expectedRevision)
}

func (m *Manager) writeWorkspaceFileValidated(projectID string, scope workspaceScope, sessionID, trimmedRelPath string, data []byte, expectedRevision string) (SessionFileEntry, error) {
	_, target, cleanRel, err := m.resolveWorkspacePath(projectID, scope, sessionID, trimmedRelPath, false)
	if err != nil {
		return SessionFileEntry{}, err
	}
	if err := checkWorkspaceWriteTarget(target, expectedRevision); err != nil {
		return SessionFileEntry{}, err
	}
	if err := atomicWriteWorkspaceFile(target, data); err != nil {
		return SessionFileEntry{}, err
	}

	scopeStr := string(scope)
	entry := buildWrittenFileEntry(scopeStr, cleanRel, target, data)
	return entry, nil
}

func checkWorkspaceWriteTarget(target, expectedRevision string) error {
	existingInfo, statErr := os.Lstat(target)
	if statErr != nil {
		if errors.Is(statErr, os.ErrNotExist) {
			if expectedRevision != "" {
				return ErrRevisionConflict
			}
			return nil
		}
		return statErr
	}
	if existingInfo.Mode()&os.ModeSymlink != 0 || existingInfo.IsDir() {
		return errors.New("cannot overwrite directory or symlink")
	}
	if expectedRevision != "" && formatRevision(existingInfo) != expectedRevision {
		return ErrRevisionConflict
	}
	return nil
}

func atomicWriteWorkspaceFile(target string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s.tmp.%d", target, time.Now().UnixNano())
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func buildWrittenFileEntry(scope, cleanRel, target string, data []byte) SessionFileEntry {
	info, err := os.Stat(target)
	if err != nil {
		info = nil
	}
	return workspaceFileEntry(scope, cleanRel, info, data)
}

// CreateWorkspaceDir creates a directory (and parents) inside the requested scope.
func (m *Manager) CreateWorkspaceDir(projectID, scope, sessionID, relPath string) (SessionFileEntry, error) {
	parsedScope, err := parseWorkspaceScope(scope)
	if err != nil {
		return SessionFileEntry{}, err
	}
	_, target, cleanRel, err := m.resolveWorkspacePath(projectID, parsedScope, strings.TrimSpace(sessionID), strings.TrimSpace(relPath), false)
	if err != nil {
		return SessionFileEntry{}, err
	}
	if err := os.MkdirAll(target, 0o755); err != nil {
		return SessionFileEntry{}, err
	}
	info, _ := os.Stat(target)
	updated := time.Now().UTC()
	if info != nil {
		updated = info.ModTime().UTC()
	}
	scopeStr := string(parsedScope)
	return SessionFileEntry{
		Scope:     scopeStr,
		Path:      cleanRel,
		Name:      filepath.Base(cleanRel),
		Kind:      "directory",
		UpdatedAt: updated,
	}, nil
}

// RenameWorkspacePath renames/moves a file or directory within the same workspace scope.
func (m *Manager) RenameWorkspacePath(projectID, scope, sessionID, srcRel, dstRel string) (SessionFileEntry, error) {
	parsedScope, err := parseWorkspaceScope(scope)
	if err != nil {
		return SessionFileEntry{}, err
	}
	tid := strings.TrimSpace(sessionID)
	_, srcAbs, _, err := m.resolveWorkspacePath(projectID, parsedScope, tid, strings.TrimSpace(srcRel), false)
	if err != nil {
		return SessionFileEntry{}, err
	}
	_, dstAbs, cleanDst, err := m.resolveWorkspacePath(projectID, parsedScope, tid, strings.TrimSpace(dstRel), false)
	if err != nil {
		return SessionFileEntry{}, err
	}
	if _, err := os.Lstat(srcAbs); err != nil {
		return SessionFileEntry{}, err
	}
	if _, err := os.Lstat(dstAbs); err == nil {
		return SessionFileEntry{}, errors.New("destination path already exists")
	}
	if err := os.MkdirAll(filepath.Dir(dstAbs), 0o755); err != nil {
		return SessionFileEntry{}, err
	}
	if err := os.Rename(srcAbs, dstAbs); err != nil {
		return SessionFileEntry{}, err
	}
	info, err := os.Stat(dstAbs)
	if err != nil {
		return SessionFileEntry{}, err
	}
	scopeStr := string(parsedScope)
	if info.IsDir() {
		return SessionFileEntry{
			Scope:     scopeStr,
			Path:      cleanDst,
			Name:      filepath.Base(cleanDst),
			Kind:      "directory",
			UpdatedAt: info.ModTime().UTC(),
		}, nil
	}
	mediaType, isText := detectFileMetaFromPath(cleanDst, dstAbs, info.Size())
	return workspaceEntry(scopeStr, cleanDst, info, mediaType, isText), nil
}

// DeleteWorkspacePath deletes a file or empty directory inside a workspace scope.
func (m *Manager) DeleteWorkspacePath(projectID, scope, sessionID, relPath string) error {
	parsedScope, err := parseWorkspaceScope(scope)
	if err != nil {
		return err
	}
	return m.deleteWorkspacePathValidated(projectID, parsedScope, strings.TrimSpace(sessionID), strings.TrimSpace(relPath))
}

func (m *Manager) deleteWorkspacePathValidated(projectID string, scope workspaceScope, sessionID, trimmedRelPath string) error {
	_, target, _, err := m.resolveWorkspacePath(projectID, scope, sessionID, trimmedRelPath, false)
	if err != nil {
		return err
	}
	if err := os.Remove(target); err != nil {
		return err
	}
	return nil
}
