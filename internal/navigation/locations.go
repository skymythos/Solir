package navigation

import (
	"encoding/json"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	maxLocationPathBytes     = 4096
	maxBasicMultilingualRune = 0xffff
)

const maxLocations = 400

type Position struct {
	Line      uint32 `json:"line"`
	Character uint32 `json:"character"`
}

type Range struct {
	Start Position `json:"start"`
	End   Position `json:"end"`
}

type Location struct {
	Path string
	Range
	Usage string
}

type rawLocation struct {
	ReferenceType        string `json:"referenceType"`
	URI                  string `json:"uri"`
	Range                *Range `json:"range"`
	TargetURI            string `json:"targetUri"`
	TargetSelectionRange *Range `json:"targetSelectionRange"`
}

func fileURI(path string) string {
	return (&url.URL{Scheme: "file", Path: filepath.ToSlash(path)}).String()
}

func SafePath(root, path string) bool {
	if !fs.ValidPath(path) || len(path) > maxLocationPathBytes || strings.ContainsAny(path, "\\\x00\r\n\t") {
		return false
	}
	for part := range strings.SplitSeq(path, "/") {
		if strings.HasPrefix(part, ".") || part == "node_modules" || part == "vendor" {
			return false
		}
	}
	canonical, err := filepath.EvalSymlinks(root)
	if err != nil {
		return false
	}
	target := filepath.Join(canonical, filepath.FromSlash(path))
	resolved, err := filepath.EvalSymlinks(target)
	if err != nil || resolved != target {
		return false
	}
	info, err := os.Stat(resolved)
	return err == nil && info.Mode().IsRegular()
}

func locationPath(root, uri string) string {
	u, err := url.Parse(uri)
	if err != nil || u.Scheme != "file" || u.Host != "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || !filepath.IsAbs(u.Path) {
		return ""
	}
	path, err := filepath.Rel(root, filepath.FromSlash(u.Path))
	if err != nil || !filepath.IsLocal(path) {
		return ""
	}
	return filepath.ToSlash(path)
}

func (r rawLocation) resolve(root string, allowed map[string]bool) (Location, bool) {
	span := r.Range
	uri := r.URI
	if r.TargetURI != "" {
		uri = r.TargetURI
		span = r.TargetSelectionRange
	}
	if span == nil || span.End.Line < span.Start.Line || span.Start.Line == span.End.Line && span.End.Character < span.Start.Character {
		return Location{}, false
	}
	path := locationPath(root, uri)
	if path == "" {
		return Location{}, false
	}
	if _, seen := allowed[path]; !seen {
		allowed[path] = SafePath(root, path)
	}
	return Location{Path: path, Range: *span, Usage: referenceUsage(r.ReferenceType)}, allowed[path]
}

func referenceUsage(kind string) string {
	switch kind {
	case "call", "read", "write", "declaration":
		return kind
	default:
		return ""
	}
}

func decodeHighlights(data json.RawMessage, root, uri string) ([]Location, error) {
	var items []struct {
		Kind  int
		Range *Range
	}
	if json.Unmarshal(data, &items) != nil {
		return nil, ErrProtocol
	}
	raw := make([]rawLocation, 0, min(len(items), maxLocations))
	for _, item := range items[:min(len(items), maxLocations)] {
		loc := rawLocation{URI: uri, Range: item.Range}
		if item.Kind == 3 {
			loc.ReferenceType = "write"
		}
		raw = append(raw, loc)
	}
	out, _ := collectLocations(raw, root)
	return out, nil
}

func decodeLocations(data json.RawMessage, root string) ([]Location, bool, error) {
	var raw []rawLocation
	if len(data) > 0 && data[0] == '{' {
		var single rawLocation
		if json.Unmarshal(data, &single) != nil {
			return nil, false, ErrProtocol
		}
		raw = []rawLocation{single}
	} else if json.Unmarshal(data, &raw) != nil {
		return nil, false, ErrProtocol
	}
	out, partial := collectLocations(raw, root)
	return out, partial, nil
}

func collectLocations(raw []rawLocation, root string) ([]Location, bool) {
	allowed := make(map[string]bool)
	type anchor struct {
		path string
		span Range
	}
	seen := make(map[anchor]bool)
	out := make([]Location, 0, min(len(raw), maxLocations))
	incomplete := false
	for i, r := range raw {
		if i >= maxLocations*4 || len(out) >= maxLocations {
			incomplete = true
			break
		}
		loc, ok := r.resolve(root, allowed)
		if !ok {
			incomplete = true
			continue
		}
		key := anchor{loc.Path, loc.Range}
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, loc)
	}
	return out, incomplete
}

func characterUnits(r rune) uint32 {
	if r > maxBasicMultilingualRune {
		return 2
	}
	return 1
}

func Offset(line string, character uint32) (int, bool) {
	var pos uint32
	for i, r := range line {
		if pos == character {
			return i, true
		}
		if pos > character {
			return 0, false
		}
		pos += characterUnits(r)
	}
	return len(line), pos == character
}

type Snippet struct {
	Text  string
	Usage string
	Start uint32
}

func Preview(line string, loc Location) (Snippet, bool) {
	line = strings.TrimSuffix(line, "\r")
	start, ok := Offset(line, loc.Start.Character)
	if !ok {
		return Snippet{}, false
	}
	end := len(line)
	if loc.Start.Line == loc.End.Line {
		end, ok = Offset(line, loc.End.Character)
		if !ok || end < start {
			return Snippet{}, false
		}
	}
	usage := loc.Usage
	if usage == "" {
		usage = classifyUsage(line[:start], line[end:])
	}
	return previewWindow(line, usage, start, loc.Start.Character), true
}

func previewWindow(line, usage string, start int, offset uint32) Snippet {
	left, right := max(0, start-140), min(len(line), start+280)
	for left > 0 && left < len(line) && !utf8.RuneStart(line[left]) {
		left--
	}
	for right < len(line) && !utf8.RuneStart(line[right]) {
		right++
	}
	text := strings.TrimLeftFunc(line[left:right], unicode.IsSpace)
	skip := right - len(text)
	if skip > start {
		skip = start
		text = line[skip:right]
	}
	for _, r := range line[skip:start] {
		offset -= characterUnits(r)
	}
	return Snippet{Text: strings.TrimRightFunc(text, unicode.IsSpace), Usage: usage, Start: offset}
}

func declarationPrefix(prefix string) bool {
	if strings.HasPrefix(prefix, "func (") && strings.HasSuffix(prefix, ")") {
		return true
	}
	words := strings.Fields(prefix)
	return len(words) > 0 && slices.Contains([]string{"func", "function", "var", "type", "const", "let", "class", "interface", "def", "fn", "trait", "enum", "struct", "val"}, words[len(words)-1])
}

func classifyUsage(before, after string) string {
	rest := strings.TrimSpace(after)
	if declarationPrefix(strings.TrimSpace(before)) || strings.HasPrefix(rest, ":=") {
		return "declaration"
	}
	if strings.HasPrefix(rest, "(") || strings.HasPrefix(rest, "?.(") {
		return "call"
	}
	for _, op := range []string{"++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^="} {
		if strings.HasPrefix(rest, op) {
			return "write"
		}
	}
	if strings.HasPrefix(rest, "=") && !strings.HasPrefix(rest, "==") && !strings.HasPrefix(rest, "=>") {
		return "write"
	}
	return "read"
}
