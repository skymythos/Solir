package textsearch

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
	"unicode"
	"unicode/utf8"
)

const (
	maxTextMatches      = 100
	maxTextQueryRunes   = 256
	searchByteBudget    = 64 << 20
	maxFilterBytes      = 1024
	maxFilterSeparators = 31
	maxSearchFileBytes  = 1 << 20
	searchPrefixBytes   = 96
	searchExcerptBytes  = 240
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

type Config struct {
	Directory        string
	Remaining        int
	Query            ContentQuery
	Scrub            func(string) string
	Walk             func(ctx context.Context, dir, start string, fn func(context.Context, *os.Root, string, fs.DirEntry, error) error) error
	RequireDirectory func(fs.DirEntry, error) error
	FilterEntry      func(fs.DirEntry, bool, bool) (bool, error)
	IsTextKnown      func(ext, name string) (bool, bool)
}

type runner struct {
	cfg       Config
	pattern   *regexp.Regexp
	include   []string
	exclude   []string
	budget    int64
	remaining int
	result    TextMatches
}

func NewMatcher(query string, scrub func(string) string) (*regexp.Regexp, error) {
	if scrub == nil || strings.TrimSpace(query) == "" || strings.ContainsAny(query, "\x00\r\n") || utf8.RuneCountInString(query) > maxTextQueryRunes {
		return nil, errors.New("invalid search query")
	}
	pattern := regexp.QuoteMeta(query)
	if strings.IndexFunc(query, unicode.IsUpper) < 0 {
		pattern = "(?i)" + pattern
	}
	return regexp.Compile(pattern)
}

func Search(ctx context.Context, cfg Config, pattern *regexp.Regexp, resolve func() (string, error)) (TextMatches, error) {
	r := &runner{cfg: cfg, pattern: pattern, budget: searchByteBudget, remaining: cfg.Remaining}
	if !r.parseMask(cfg.Query.FileMask) {
		return TextMatches{InvalidMask: true}, nil
	}
	dir, err := resolve()
	if err != nil {
		return TextMatches{}, err
	}
	return r.search(ctx, dir)
}

func (s *runner) parseMask(input string) bool {
	if len(input) > maxFilterBytes || strings.Count(input, ",") > maxFilterSeparators || strings.ContainsAny(input, "\x00\r\n\\") {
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

func (s *runner) search(ctx context.Context, dir string) (TextMatches, error) {
	err := s.cfg.Walk(ctx, dir, s.cfg.Directory, func(bounded context.Context, root *os.Root, name string, d fs.DirEntry, walkErr error) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if name == s.cfg.Directory {
			return s.cfg.RequireDirectory(d, walkErr)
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

func (s *runner) visit(root *os.Root, name string, d fs.DirEntry) error {
	if skip, action := s.cfg.FilterEntry(d, true, true); skip {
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

func (s *runner) eligible(name string) bool {
	if matchesMasks(s.exclude, name) || len(s.include) > 0 && !matchesMasks(s.include, name) {
		return false
	}
	if name != strings.TrimSpace(name) || !utf8.ValidString(name) || name != s.cfg.Scrub(name) {
		return false
	}
	text, known := s.cfg.IsTextKnown(strings.ToLower(path.Ext(name)), name)
	return !known || text
}

func (s *runner) read(root *os.Root, name string, d fs.DirEntry) error {
	info, err := d.Info()
	if err != nil || info.Size() > maxSearchFileBytes || info.Size() > s.budget {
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
	return s.find(name, s.cfg.Scrub(string(raw)))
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

func (s *runner) find(name, content string) error {
	line := 0
	for row := range strings.SplitSeq(content, "\n") {
		line++
		span := s.pattern.FindStringIndex(row)
		if span == nil {
			continue
		}
		if len(s.result.Matches) == maxTextMatches {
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
	if len(s) <= searchPrefixBytes {
		return s
	}
	start := len(s) - searchPrefixBytes
	for !utf8.RuneStart(s[start]) {
		start++
	}
	return "…" + s[start:]
}

func searchSuffix(s string) string {
	if len(s) <= searchExcerptBytes {
		return s
	}
	end := searchExcerptBytes
	for !utf8.RuneStart(s[end]) {
		end--
	}
	return s[:end] + "…"
}
