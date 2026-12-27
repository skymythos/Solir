package projects

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"strings"
)

const maxTreeFilterBytes = 16384

type ProjectTreeQuery struct {
	Directory      string
	Filter         string
	DirectChildren bool
}

type treeListing struct {
	directory string
	filter    string
	entries   []SessionFileEntry
	truncated bool
	remaining int
}

func parseTreeQuery(q ProjectTreeQuery) (*treeListing, error) {
	filter := strings.ToLower(strings.TrimSpace(q.Filter))
	if q.DirectChildren == (filter != "") || len(filter) > maxTreeFilterBytes || strings.ContainsRune(filter, 0) {
		return nil, errors.New("invalid tree filter")
	}
	if q.Directory != "" && (!q.DirectChildren || !sourcePathAllowed(q.Directory)) {
		return nil, errors.New("invalid directory")
	}
	directory := q.Directory
	if directory == "" {
		directory = "."
	}
	for part := range strings.SplitSeq(directory, "/") {
		if _, skip := skippedWorkspaceDirs[part]; skip {
			return nil, errors.New("excluded directory")
		}
	}
	return &treeListing{directory: directory, filter: filter, remaining: 200000}, nil
}

func (m *Manager) BrowseProjectFiles(ctx context.Context, projectID, sessionID string, q ProjectTreeQuery) ([]SessionFileEntry, bool, error) {
	listing, err := parseTreeQuery(q)
	if err != nil {
		return nil, false, err
	}
	dir, _, _, err := m.resolveWorkspacePath(projectID, scopeProject, strings.TrimSpace(sessionID), q.Directory, true)
	if err != nil {
		return nil, false, err
	}
	return listing.read(ctx, dir)
}

func (l *treeListing) read(ctx context.Context, dir string) ([]SessionFileEntry, bool, error) {
	err := walkWorkspace(ctx, dir, l.directory, func(bounded context.Context, _ *os.Root, path string, d fs.DirEntry, walkErr error) error {
		if err := bounded.Err(); err != nil {
			return err
		}
		if path == l.directory {
			return requireDirectory(d, walkErr)
		}
		if walkErr != nil {
			return nil
		}
		return l.visit(path, d)
	})
	if err != nil {
		return nil, false, err
	}
	sortWorkspaceEntries(l.entries)
	return l.entries, l.truncated, nil
}

func walkWorkspace(ctx context.Context, dir, directory string, visit func(context.Context, *os.Root, string, fs.DirEntry, error) error) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	bounded, cancel := workspaceWalkBudget.bind(ctx)
	defer cancel()
	return fs.WalkDir(root.FS(), directory, func(name string, d fs.DirEntry, walkErr error) error {
		return visit(bounded, root, name, d, walkErr)
	})
}

func requireDirectory(d fs.DirEntry, err error) error {
	if err != nil {
		return err
	}
	if !d.IsDir() {
		return errors.New("expected a directory")
	}
	return nil
}

func (l *treeListing) visit(path string, d fs.DirEntry) error {
	l.remaining--
	if l.remaining < 0 {
		l.truncated = true
		return fs.SkipAll
	}
	if skip, action := filterWalkEntry(d, true, true); skip {
		return action
	}
	if l.filter != "" && !strings.Contains(strings.ToLower(path), l.filter) {
		return nil
	}
	if len(l.entries) >= maxWorkspaceListEntries {
		l.truncated = true
		return fs.SkipAll
	}
	if d.IsDir() {
		l.entries = append(l.entries, SessionFileEntry{Scope: string(scopeProject), Path: path, Name: d.Name(), Kind: "directory"})
		if l.filter == "" {
			return fs.SkipDir
		}
		return nil
	}
	info, err := d.Info()
	if err != nil || !info.Mode().IsRegular() {
		return nil
	}
	l.entries = append(l.entries, SessionFileEntry{Scope: string(scopeProject), Path: path, Name: d.Name(), Kind: "file", Size: info.Size()})
	return nil
}
