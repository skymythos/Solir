package projects

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

func textSearchRoot(t *testing.T) (string, *Manager) {
	t.Helper()
	dir := t.TempDir()
	return dir, NewManager(t.TempDir(), func(string, string) (string, error) { return dir, nil })
}

func keepSearchText(text string) string { return text }

func TestSearchProjectFiles(t *testing.T) {
	dir, m := textSearchRoot(t)
	for _, name := range []string{"src/view.ts", "src/view.test.ts", "src/sub/view.ts", "src/sub/view.css", "lib/view.ts", "src/.git/obj.ts", "src/node_modules/obj.ts", "src/.env"} {
		if err := os.MkdirAll(filepath.Join(dir, filepath.Dir(name)), 0700); err != nil {
			t.Fatal(err)
		}
		writeReviewFile(t, dir, name, "alpha\n  Pick(1) Pick(2)\r\npick(3)")
	}
	writeReviewFile(t, dir, "src/binary.ts", "pick(\x00")
	if err := os.Symlink(filepath.Join(dir, "lib"), filepath.Join(dir, "src", "linked")); err != nil {
		t.Fatal(err)
	}
	q := ContentQuery{Directory: "src", Query: "pick(", FileMask: "*.ts, !*.test.ts"}
	result, err := m.SearchProjectFiles(t.Context(), "p", "s", q, keepSearchText)
	if err != nil || len(result.Matches) != 4 || result.Skipped || result.Limited {
		t.Fatalf("got %+v %v", result, err)
	}
	if first := result.Matches[0]; first != (FileMatch{Path: "src/sub/view.ts", Line: 2, Before: "  ", Match: "Pick(", After: "1) Pick(2)"}) {
		t.Fatal(first)
	}
	q.Query = "Pick("
	q.FileMask = "*.css"
	result, err = m.SearchProjectFiles(t.Context(), "p", "s", q, keepSearchText)
	if err != nil || len(result.Matches) != 1 || result.Matches[0].Path != "src/sub/view.css" {
		t.Fatalf("got %+v %v", result, err)
	}
	q.Directory = "src/linked"
	if _, err := m.SearchProjectFiles(t.Context(), "p", "s", q, keepSearchText); err == nil {
		t.Fatal("followed symlink")
	}
}

func TestContentSearchLimits(t *testing.T) {
	dir, m := textSearchRoot(t)
	writeReviewFile(t, dir, "big.txt", strings.Repeat("x", 1<<20)+"0")
	row := strings.Repeat("é", 103) + "x" + strings.Repeat("ü", 139)
	writeReviewFile(t, dir, "rows.txt", strings.Repeat(row+"\n", 101))
	q := ContentQuery{Query: "x"}
	res, err := m.SearchProjectFiles(t.Context(), "p", "s", q, keepSearchText)
	if err != nil || len(res.Matches) != 100 || !res.Limited || !res.Skipped {
		t.Fatalf("got %d results, limited %v skipped %v %v", len(res.Matches), res.Limited, res.Skipped, err)
	}
	last := res.Matches[99]
	if last.Line != 100 || !utf8.ValidString(last.Before+last.After) || !strings.HasPrefix(last.Before, "…") || !strings.HasSuffix(last.After, "…") {
		t.Fatal(last)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := m.SearchProjectFiles(ctx, "p", "s", q, keepSearchText); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestContentSearchRejectedInputs(t *testing.T) {
	_, m := textSearchRoot(t)
	for _, input := range []ContentQuery{{Query: "x", Directory: ".git"}, {Query: "x", Directory: ".."}, {Query: "x", Directory: "node_modules"}, {Query: " "}, {Query: "\x00"}, {Query: "\nX"}, {Query: strings.Repeat("x", 257)}} {
		if _, err := m.SearchProjectFiles(t.Context(), "p", "s", input, keepSearchText); err == nil {
			t.Fatalf("accepted %+v", input)
		}
	}
	for _, mask := range []string{"[", "!", "a\nb", strings.Repeat("*.txt,", 34)} {
		res, err := m.SearchProjectFiles(t.Context(), "p", "s", ContentQuery{Query: "x", FileMask: mask}, keepSearchText)
		if err != nil || !res.InvalidMask {
			t.Fatalf("mask %q: %+v %v", mask, res, err)
		}
	}
}
