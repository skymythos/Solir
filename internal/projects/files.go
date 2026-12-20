package projects

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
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
	return SessionFileEntry{
		Scope:     scope,
		Path:      slashRel,
		Name:      d.Name(),
		Kind:      "file",
		MediaType: mediaType,
		Text:      isText,
		Revision:  formatRevision(fInfo),
		Size:      fInfo.Size(),
		UpdatedAt: fInfo.ModTime().UTC(),
	}, true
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

// ReadWorkspaceFile reads up to maxBytes of a file in the requested scope.
func (m *Manager) ReadWorkspaceFile(projectID, scope, sessionID, relPath string, maxBytes int64) ([]byte, SessionFileEntry, error) {
	parsedScope, err := parseWorkspaceScope(scope)
	if err != nil {
		return nil, SessionFileEntry{}, err
	}
	return m.readWorkspaceFileValidated(projectID, parsedScope, strings.TrimSpace(sessionID), strings.TrimSpace(relPath), maxBytes)
}

func (m *Manager) readWorkspaceFileValidated(projectID string, scope workspaceScope, sessionID, trimmedRelPath string, maxBytes int64) ([]byte, SessionFileEntry, error) {
	if maxBytes <= 0 {
		maxBytes = defaultMaxReadBytes
	}
	_, target, cleanRel, err := m.resolveWorkspacePath(projectID, scope, sessionID, trimmedRelPath, false)
	if err != nil {
		return nil, SessionFileEntry{}, err
	}
	info, err := os.Lstat(target)
	if err != nil {
		return nil, SessionFileEntry{}, err
	}
	if info.Mode()&os.ModeSymlink != 0 || info.IsDir() {
		return nil, SessionFileEntry{}, errors.New("unsupported file type")
	}

	f, err := os.Open(target)
	if err != nil {
		return nil, SessionFileEntry{}, err
	}
	defer func() { _ = f.Close() }()

	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, SessionFileEntry{}, err
	}
	if int64(len(data)) > maxBytes {
		data = data[:maxBytes]
	}

	mediaType, isText := detectFileMeta(cleanRel, data)
	entry := SessionFileEntry{
		Scope:     string(scope),
		Path:      cleanRel,
		Name:      filepath.Base(cleanRel),
		Kind:      "file",
		MediaType: mediaType,
		Text:      isText,
		Revision:  formatRevision(info),
		Size:      info.Size(),
		UpdatedAt: info.ModTime().UTC(),
	}
	return data, entry, nil
}

// OpenWorkspaceFileForRaw opens a workspace file (or index.html inside a directory) for streaming HTTP responses.
func (m *Manager) OpenWorkspaceFileForRaw(projectID, scope, sessionID, relPath string) (*os.File, SessionFileEntry, error) {
	parsedScope, err := parseWorkspaceScope(scope)
	if err != nil {
		return nil, SessionFileEntry{}, err
	}
	trimmedRel := strings.TrimSpace(relPath)
	rootAbs, target, cleanRel, err := m.resolveWorkspacePath(projectID, parsedScope, strings.TrimSpace(sessionID), trimmedRel, trimmedRel == "")
	if err != nil {
		return nil, SessionFileEntry{}, err
	}
	info, err := os.Lstat(target)
	if err != nil {
		return nil, SessionFileEntry{}, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, SessionFileEntry{}, errors.New("unsupported symlink file")
	}
	if info.IsDir() {
		target, info, cleanRel, err = resolveDirectoryIndexFile(rootAbs, target, cleanRel)
		if err != nil {
			return nil, SessionFileEntry{}, err
		}
	}
	if !info.Mode().IsRegular() {
		return nil, SessionFileEntry{}, errors.New("unsupported file type")
	}
	return openRegularWorkspaceFile(target, string(parsedScope), cleanRel, info)
}

func resolveDirectoryIndexFile(rootAbs, dirTarget, cleanRel string) (string, os.FileInfo, string, error) {
	for _, idxName := range []string{"index.html", "index.htm"} {
		cand := filepath.Join(dirTarget, idxName)
		cInfo, cErr := os.Lstat(cand)
		if cErr == nil && cInfo.Mode()&os.ModeSymlink == 0 && cInfo.Mode().IsRegular() && pathWithinRoot(rootAbs, cand) {
			foundRel := idxName
			if cleanRel != "" {
				foundRel = cleanRel + "/" + idxName
			}
			return cand, cInfo, foundRel, nil
		}
	}
	return "", nil, "", os.ErrNotExist
}

func openRegularWorkspaceFile(target, scope, cleanRel string, info os.FileInfo) (*os.File, SessionFileEntry, error) {
	f, err := os.Open(target)
	if err != nil {
		return nil, SessionFileEntry{}, err
	}
	sample := make([]byte, 512)
	n, _ := io.ReadFull(f, sample)
	if _, sErr := f.Seek(0, io.SeekStart); sErr != nil {
		_ = f.Close()
		return nil, SessionFileEntry{}, sErr
	}
	mediaType, isText := detectFileMeta(cleanRel, sample[:n])
	return f, SessionFileEntry{
		Scope:     scope,
		Path:      cleanRel,
		Name:      filepath.Base(cleanRel),
		Kind:      "file",
		MediaType: mediaType,
		Text:      isText,
		Revision:  formatRevision(info),
		Size:      info.Size(),
		UpdatedAt: info.ModTime().UTC(),
	}, nil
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
	var size int64
	updated := time.Now().UTC()
	rev := ""
	if err == nil && info != nil {
		size = info.Size()
		updated = info.ModTime().UTC()
		rev = formatRevision(info)
	}
	mediaType, isText := detectFileMeta(cleanRel, data)
	return SessionFileEntry{
		Scope:     scope,
		Path:      cleanRel,
		Name:      filepath.Base(cleanRel),
		Kind:      "file",
		MediaType: mediaType,
		Text:      isText,
		Revision:  rev,
		Size:      size,
		UpdatedAt: updated,
	}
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
	return SessionFileEntry{
		Scope:     scopeStr,
		Path:      cleanDst,
		Name:      filepath.Base(cleanDst),
		Kind:      "file",
		MediaType: mediaType,
		Text:      isText,
		Revision:  formatRevision(info),
		Size:      info.Size(),
		UpdatedAt: info.ModTime().UTC(),
	}, nil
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

func detectFileMetaFromPath(relPath, absPath string, size int64) (string, bool) {
	ext := strings.ToLower(filepath.Ext(relPath))
	if mt, isTxt, known := classifyPathMeta(ext, relPath); known {
		return mt, isTxt
	}
	if size == 0 {
		return "text/plain; charset=utf-8", true
	}
	f, err := os.Open(absPath)
	if err != nil {
		return "application/octet-stream", false
	}
	defer func() { _ = f.Close() }()
	buf := make([]byte, 2048)
	n, _ := io.ReadFull(f, buf)
	return detectFileMetaFromSample(ext, buf[:n])
}

func detectFileMeta(relPath string, sample []byte) (string, bool) {
	ext := strings.ToLower(filepath.Ext(relPath))
	if mt, isTxt, known := classifyPathMeta(ext, relPath); known {
		return mt, isTxt
	}
	return detectFileMetaFromSample(ext, sample)
}

func classifyPathMeta(ext, relPath string) (string, bool, bool) {
	if ext != "" {
		if mt, isTxt, known := classifyKnownExtension(ext); known {
			return mt, isTxt, true
		}
	}
	switch strings.ToLower(filepath.Base(relPath)) {
	case "makefile", "dockerfile", "agents.md", ".gitignore", ".env", ".dockerignore":
		return "text/plain; charset=utf-8", true, true
	}
	return "", false, false
}

func detectFileMetaFromSample(ext string, sample []byte) (string, bool) {
	if len(sample) == 0 {
		return "text/plain; charset=utf-8", true
	}
	if !bytes.ContainsRune(sample, 0) && utf8.Valid(sample) {
		if mt := mime.TypeByExtension(ext); mt != "" {
			return mt, true
		}
		return "text/plain; charset=utf-8", true
	}
	if mt := mime.TypeByExtension(ext); mt != "" {
		return mt, false
	}
	return "application/octet-stream", false
}

type knownExtMeta struct {
	mediaType string
	isText    bool
}

var knownExtensionMap = map[string]knownExtMeta{
	".md":       {mediaType: "text/markdown; charset=utf-8", isText: true},
	".markdown": {mediaType: "text/markdown; charset=utf-8", isText: true},
	".html":     {mediaType: "text/html; charset=utf-8", isText: true},
	".htm":      {mediaType: "text/html; charset=utf-8", isText: true},
	".css":      {mediaType: "text/css; charset=utf-8", isText: true},
	".scss":     {mediaType: "text/css; charset=utf-8", isText: true},
	".js":       {mediaType: "application/javascript; charset=utf-8", isText: true},
	".mjs":      {mediaType: "application/javascript; charset=utf-8", isText: true},
	".cjs":      {mediaType: "application/javascript; charset=utf-8", isText: true},
	".ts":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".tsx":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".jsx":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".json":     {mediaType: "application/json; charset=utf-8", isText: true},
	".yaml":     {mediaType: "text/yaml; charset=utf-8", isText: true},
	".yml":      {mediaType: "text/yaml; charset=utf-8", isText: true},
	".toml":     {mediaType: "text/plain; charset=utf-8", isText: true},
	".go":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".swift":    {mediaType: "text/plain; charset=utf-8", isText: true},
	".py":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".rs":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".sh":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".zsh":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".sql":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".txt":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".log":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".c":        {mediaType: "text/plain; charset=utf-8", isText: true},
	".h":        {mediaType: "text/plain; charset=utf-8", isText: true},
	".cpp":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".hpp":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".java":     {mediaType: "text/plain; charset=utf-8", isText: true},
	".kt":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".rb":       {mediaType: "text/plain; charset=utf-8", isText: true},
	".php":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".env":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".ini":      {mediaType: "text/plain; charset=utf-8", isText: true},
	".conf":     {mediaType: "text/plain; charset=utf-8", isText: true},
	".csv":      {mediaType: "text/csv; charset=utf-8", isText: true},
	".tsv":      {mediaType: "text/csv; charset=utf-8", isText: true},
	".xml":      {mediaType: "application/xml; charset=utf-8", isText: true},
	".svg":      {mediaType: "image/svg+xml", isText: true},
	".png":      {mediaType: "image/png", isText: false},
	".jpg":      {mediaType: "image/jpeg", isText: false},
	".jpeg":     {mediaType: "image/jpeg", isText: false},
	".gif":      {mediaType: "image/gif", isText: false},
	".webp":     {mediaType: "image/webp", isText: false},
	".ico":      {mediaType: "image/x-icon", isText: false},
	".pdf":      {mediaType: "application/pdf", isText: false},
	".docx":     {mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", isText: false},
	".xlsx":     {mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", isText: false},
	".pptx":     {mediaType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", isText: false},
	".doc":      {mediaType: "application/msword", isText: false},
	".xls":      {mediaType: "application/vnd.ms-excel", isText: false},
	".ppt":      {mediaType: "application/vnd.ms-powerpoint", isText: false},
	".zip":      {mediaType: "application/zip", isText: false},
	".mp4":      {mediaType: "video/mp4", isText: false},
	".mp3":      {mediaType: "audio/mpeg", isText: false},
	".wav":      {mediaType: "audio/wav", isText: false},
}

func classifyKnownExtension(ext string) (mediaType string, isText bool, known bool) {
	meta, ok := knownExtensionMap[ext]
	if !ok {
		return "", false, false
	}
	return meta.mediaType, meta.isText, true
}
