package projects

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const contentSampleBytes = 512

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
	f, cleanRel, info, err := m.openWorkspaceFile(projectID, scope, sessionID, trimmedRelPath, false)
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

	return data, workspaceFileEntry(string(scope), cleanRel, info, data), nil
}

// OpenWorkspaceFileForRaw opens a workspace file (or index.html inside a directory) for streaming HTTP responses.
func (m *Manager) OpenWorkspaceFileForRaw(projectID, scope, sessionID, relPath string) (*os.File, SessionFileEntry, error) {
	parsedScope, err := parseWorkspaceScope(scope)
	if err != nil {
		return nil, SessionFileEntry{}, err
	}
	f, cleanRel, info, err := m.openWorkspaceFile(projectID, parsedScope, strings.TrimSpace(sessionID), strings.TrimSpace(relPath), true)
	if err != nil {
		return nil, SessionFileEntry{}, err
	}
	sample := make([]byte, contentSampleBytes)
	n, readErr := io.ReadFull(f, sample)
	if readErr != nil && !errors.Is(readErr, io.ErrUnexpectedEOF) && !errors.Is(readErr, io.EOF) {
		return nil, SessionFileEntry{}, errors.Join(readErr, f.Close())
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return nil, SessionFileEntry{}, errors.Join(err, f.Close())
	}
	return f, workspaceFileEntry(string(parsedScope), cleanRel, info, sample[:n]), nil
}

func (m *Manager) openWorkspaceFile(projectID string, scope workspaceScope, sessionID, rel string, serveIndex bool) (*os.File, string, os.FileInfo, error) {
	root, target, clean, err := m.resolveWorkspacePath(projectID, scope, sessionID, rel, serveIndex && rel == "")
	if err != nil {
		return nil, "", nil, err
	}
	info, err := os.Lstat(target)
	if err != nil {
		return nil, "", nil, err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return nil, "", nil, errors.New("unsupported symlink file")
	}
	if serveIndex && info.IsDir() {
		info, clean, err = resolveDirectoryIndexFile(root, target, clean)
		if err != nil {
			return nil, "", nil, err
		}
	}
	if !info.Mode().IsRegular() {
		return nil, "", nil, errors.New("unsupported file type")
	}
	f, err := os.OpenInRoot(root, filepath.FromSlash(clean))
	if err != nil {
		return nil, "", nil, err
	}
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, "", nil, errors.Join(errors.New("workspace file changed while opening"), err, f.Close())
	}
	return f, clean, opened, nil
}

func resolveDirectoryIndexFile(rootAbs, dirTarget, cleanRel string) (os.FileInfo, string, error) {
	for _, idxName := range []string{"index.html", "index.htm"} {
		cand := filepath.Join(dirTarget, idxName)
		cInfo, cErr := os.Lstat(cand)
		if cErr == nil && cInfo.Mode()&os.ModeSymlink == 0 && cInfo.Mode().IsRegular() && pathWithinRoot(rootAbs, cand) {
			foundRel := idxName
			if cleanRel != "" {
				foundRel = cleanRel + "/" + idxName
			}
			return cInfo, foundRel, nil
		}
	}
	return nil, "", os.ErrNotExist
}
