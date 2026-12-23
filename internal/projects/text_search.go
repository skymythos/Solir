package projects

import (
	"bytes"
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type ContentQuery struct {
	Directory string
	Query     string
	FileMask  string
}

type FileMatch struct {
	Path   string
	Line   int
	Before string
	Match  string
	After  string
}

type TextMatches struct {
	Matches     []FileMatch
	Limited     bool
	Skipped     bool
	InvalidMask bool
}

type contentSearch struct {
	directory string
	pattern   *regexp.Regexp
	include   []string
	exclude   []string
	scrub     func(string) string
	budget    int64
	remaining int
	result    TextMatches
}

func (m *Manager) SearchProjectFiles(ctx context.Context, projectID, sessionID string, q ContentQuery, scrub func(string) string) (TextMatches, error) {
	listing, err := parseTreeQuery(ProjectTreeQuery{Directory: q.Directory, DirectChildren: true})
	if err != nil {
		return TextMatches{}, err
	}
	if scrub == nil || strings.TrimSpace(q.Query) == "" || strings.ContainsAny(q.Query, "\x00\r\n") || utf8.RuneCountInString(q.Query) > 256 {
		return TextMatches{}, errors.New("invalid search query")
	}
	pattern := regexp.QuoteMeta(q.Query)
	if strings.IndexFunc(q.Query, unicode.IsUpper) < 0 {
		pattern = "(?i)" + pattern
	}
	matcher, err := regexp.Compile(pattern)
	if err != nil {
		return TextMatches{}, err
	}
	s := &contentSearch{directory: listing.directory, pattern: matcher, scrub: scrub, budget: 64 << 20, remaining: listing.remaining}
	if !s.parseMask(q.FileMask) {
		return TextMatches{InvalidMask: true}, nil
	}
	root, _, _, err := m.resolveWorkspacePath(projectID, scopeProject, strings.TrimSpace(sessionID), q.Directory, true)
	if err != nil {
		return TextMatches{}, err
	}
	return s.search(ctx, root)
}

func (s *contentSearch) parseMask(input string) bool {
	if len(input) > 1024 || strings.Count(input, ",") > 31 || strings.ContainsAny(input, "\x00\r\n\\") {
		return false
	}
	for part := range strings.SplitSeq(input, ",") {
		mask := strings.TrimSpace(part)
		if mask == "" {
			continue
		}
		glob, negate := strings.CutPrefix(mask, "!")
		if glob == "" || strings.HasPrefix(glob, "!") {
			return false
		}
		if _, err := path.Match(glob, ""); err != nil {
			return false
		}
		if negate {
			s.exclude = append(s.exclude, glob)
			continue
		}
		s.include = append(s.include, glob)
	}
	return true
}

func matchesMasks(patterns []string, name string) bool {
	for _, pattern := range patterns {
		candidate := name
		if !strings.Contains(pattern, "/") {
			candidate = path.Base(name)
		}
		if found, err := path.Match(pattern, candidate); err == nil && found {
			return true
		}
	}
	return false
}

func (s *contentSearch) search(ctx context.Context, dir string) (TextMatches, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return TextMatches{}, err
	}
	defer func() { _ = root.Close() }()
	bounded, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	err = fs.WalkDir(root.FS(), s.directory, func(name string, d fs.DirEntry, walkErr error) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if name == s.directory {
			return requireDirectory(d, walkErr)
		}
		s.remaining--
		if bounded.Err() != nil || s.remaining < 0 || s.budget <= 0 {
			s.result.Skipped = true
			return fs.SkipAll
		}
		if walkErr != nil {
			s.result.Skipped = true
			return nil
		}
		return s.visit(root, name, d)
	})
	return s.result, err
}

func (s *contentSearch) visit(root *os.Root, name string, d fs.DirEntry) error {
	if skip, action := filterWalkEntry(d, true, true); skip {
		return action
	}
	if d.IsDir() {
		if strings.HasPrefix(d.Name(), ".") || matchesMasks(s.exclude, name) {
			return fs.SkipDir
		}
		return nil
	}
	if !d.Type().IsRegular() || !s.eligible(name) {
		return nil
	}
	return s.read(root, name, d)
}

func (s *contentSearch) eligible(name string) bool {
	if matchesMasks(s.exclude, name) || len(s.include) > 0 && !matchesMasks(s.include, name) {
		return false
	}
	if name != strings.TrimSpace(name) || !utf8.ValidString(name) || name != s.scrub(name) {
		return false
	}
	_, text, known := classifyPathMeta(strings.ToLower(path.Ext(name)), name)
	return !known || text
}

func (s *contentSearch) read(root *os.Root, name string, d fs.DirEntry) error {
	info, err := d.Info()
	if err != nil || info.Size() > 1<<20 || info.Size() > s.budget {
		s.result.Skipped = true
		return nil
	}
	s.budget -= info.Size()
	raw, err := readSearchFile(root, name, info)
	if err != nil {
		s.result.Skipped = true
		return nil
	}
	if bytes.IndexByte(raw, 0) >= 0 || !utf8.Valid(raw) {
		return nil
	}
	return s.find(name, s.scrub(string(raw)))
}

func readSearchFile(root *os.Root, name string, info fs.FileInfo) ([]byte, error) {
	if !info.Mode().IsRegular() {
		return nil, errors.New("not a regular file")
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(opened, info) {
		return nil, errors.New("file changed")
	}
	raw, err := io.ReadAll(io.LimitReader(f, info.Size()+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) != info.Size() {
		return nil, errors.New("size changed")
	}
	return raw, nil
}

func (s *contentSearch) find(name, content string) error {
	line := 0
	for row := range strings.SplitSeq(content, "\n") {
		line++
		span := s.pattern.FindStringIndex(row)
		if span == nil {
			continue
		}
		if len(s.result.Matches) == 100 {
			s.result.Limited = true
			return fs.SkipAll
		}
		s.result.Matches = append(s.result.Matches, FileMatch{
			Path: name, Line: line, Before: searchPrefix(row[:span[0]]), Match: row[span[0]:span[1]], After: searchSuffix(strings.TrimSuffix(row[span[1]:], "\r")),
		})
	}
	return nil
}

func searchPrefix(s string) string {
	if len(s) <= 96 {
		return s
	}
	start := len(s) - 96
	for !utf8.RuneStart(s[start]) {
		start++
	}
	return "…" + s[start:]
}

func searchSuffix(s string) string {
	if len(s) <= 240 {
		return s
	}
	end := 240
	for !utf8.RuneStart(s[end]) {
		end--
	}
	return s[:end] + "…"
}
