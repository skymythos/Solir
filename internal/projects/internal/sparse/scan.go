package sparse

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const (
	MaxSingleFileBytes = 8 << 20
	maxTotalBytes      = 64 << 20
	maxFileCount       = 2000
	maxWalkDepth       = 8
	budgetErr          = "directory exceeds sparse workspace budget (64 MiB or 2000 files); initialize Git or open a subdirectory"
)

type BaselineInfo struct {
	Revision    string
	Branch      string
	Commit      string
	FileDigests map[string]string
}

type ScanResult struct {
	Branch      string
	Revision    string
	FileDigests map[string]string
	Tracked     []string
}

type scanState struct {
	root        *os.Root
	dir         string
	digests     map[string]string
	tracked     []string
	totalBytes  int64
	pathAllowed func(string) bool
}

type dirEntry struct {
	rel   string
	depth int
}

func IsSkippedDirName(name string) bool {
	switch strings.ToLower(name) {
	case "node_modules", "target", "dist", "build", "out", "vendor",
		".venv", "venv", "__pycache__", ".gradle", ".next", ".nuxt",
		".turbo", ".cache", ".parcel-cache", ".pytest_cache", ".mypy_cache",
		".codegraph", ".playwright-cli", "pods", "deriveddata", ".build", "coverage":
		return true
	default:
		return false
	}
}

func BranchLabel(dir string) string {
	base := filepath.Base(dir)
	if base == "" || base == "." || base == string(filepath.Separator) {
		return "workspace"
	}
	return base
}

func writeDigestField(h io.Writer, value string) {
	if _, err := io.WriteString(h, value); err != nil {
		return
	}
}

func ComputeRevision(dir string, digests map[string]string) string {
	h := sha256.New()
	writeDigestField(h, fmt.Sprintf("sparse\x00%q\x00", dir))
	paths := slices.Sorted(maps.Keys(digests))
	for _, p := range paths {
		writeDigestField(h, fmt.Sprintf("%q\x00%s\x00", p, digests[p]))
	}
	return hex.EncodeToString(h.Sum(nil))
}

func RegularFileSHA256AndMode(root *os.Root, baseDir, rel string) (string, fs.FileMode, error) {
	info, err := root.Lstat(rel)
	if err != nil {
		return "", 0, err
	}
	if !info.Mode().IsRegular() {
		return "", 0, fmt.Errorf("not a regular file: %q", rel)
	}
	abs := filepath.Join(baseDir, rel)
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil || resolved != abs {
		return "", 0, fmt.Errorf("file changed or traverses symbolic link: %q", rel)
	}
	file, err := root.Open(rel)
	if err != nil {
		return "", 0, err
	}
	defer func() { _ = file.Close() }()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(opened, info) {
		return "", 0, fmt.Errorf("file changed while reading: %q", rel)
	}
	sum := sha256.New()
	if _, err := io.Copy(sum, file); err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(sum.Sum(nil)), info.Mode(), nil
}

func (s *scanState) visitEntry(item dirEntry, entry fs.DirEntry) (*dirEntry, error) {
	name := entry.Name()
	if name == ".git" || name == ".DS_Store" {
		return nil, nil
	}
	rel := name
	if item.rel != "" {
		rel = filepath.Join(item.rel, name)
	}
	if !s.pathAllowed(rel) {
		return nil, nil
	}
	info, err := s.root.Lstat(rel)
	if err != nil || info.Mode()&fs.ModeSymlink != 0 {
		return nil, nil
	}
	abs := filepath.Join(s.dir, rel)
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil || resolved != abs {
		return nil, nil
	}
	if info.IsDir() {
		return s.visitDir(rel, name, item.depth), nil
	}
	if !info.Mode().IsRegular() {
		return nil, nil
	}
	return nil, s.recordFile(rel, info.Size())
}

func (s *scanState) visitDir(rel, name string, depth int) *dirEntry {
	if IsSkippedDirName(name) || depth >= maxWalkDepth {
		return nil
	}
	if _, gitErr := s.root.Lstat(filepath.Join(rel, ".git")); gitErr == nil {
		return nil
	}
	return &dirEntry{rel: rel, depth: depth + 1}
}

func (s *scanState) recordFile(rel string, size int64) error {
	if size > MaxSingleFileBytes {
		return nil
	}
	if len(s.tracked) >= maxFileCount || s.totalBytes+size > maxTotalBytes {
		return errors.New(budgetErr)
	}
	digest, _, err := RegularFileSHA256AndMode(s.root, s.dir, rel)
	if err != nil {
		return err
	}
	s.digests[rel] = digest
	s.tracked = append(s.tracked, rel)
	s.totalBytes += size
	return nil
}

func InspectDirectory(ctx context.Context, dir string, pathAllowed func(string) bool) (ScanResult, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return ScanResult{}, err
	}
	defer func() { _ = root.Close() }()
	state := &scanState{
		root:        root,
		dir:         dir,
		digests:     make(map[string]string),
		pathAllowed: pathAllowed,
	}
	queue := []dirEntry{{rel: "", depth: 0}}
	for len(queue) > 0 {
		if err := ctx.Err(); err != nil {
			return ScanResult{}, err
		}
		item := queue[0]
		queue = queue[1:]
		nextDirs, err := state.scanDirectory(item)
		if err != nil {
			return ScanResult{}, err
		}
		queue = append(queue, nextDirs...)
	}
	slices.Sort(state.tracked)
	return ScanResult{
		Branch:      BranchLabel(dir),
		Revision:    ComputeRevision(dir, state.digests),
		FileDigests: state.digests,
		Tracked:     state.tracked,
	}, nil
}

func (s *scanState) scanDirectory(item dirEntry) ([]dirEntry, error) {
	fullDir := s.dir
	if item.rel != "" {
		fullDir = filepath.Join(s.dir, item.rel)
	}
	entries, err := os.ReadDir(fullDir)
	if err != nil {
		return nil, err
	}
	var subdirs []dirEntry
	for _, entry := range entries {
		next, err := s.visitEntry(item, entry)
		if err != nil {
			return nil, err
		}
		if next != nil {
			subdirs = append(subdirs, *next)
		}
	}
	return subdirs, nil
}

func DetectChildGitRepos(dir string, limit int) []string {
	if strings.TrimSpace(dir) == "" || limit <= 0 {
		return nil
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var repos []string
	for _, entry := range entries {
		if !entry.IsDir() || entry.Type()&fs.ModeSymlink != 0 {
			continue
		}
		name := entry.Name()
		if name == ".git" || IsSkippedDirName(name) {
			continue
		}
		if _, err := os.Lstat(filepath.Join(dir, name, ".git")); err != nil {
			continue
		}
		repos = append(repos, name)
	}
	slices.Sort(repos)
	if len(repos) > limit {
		return repos[:limit]
	}
	return repos
}
