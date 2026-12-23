package projects

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func treeNames(t *testing.T, root string, query ProjectTreeQuery) []string {
	t.Helper()
	l, err := parseTreeQuery(query)
	if err != nil {
		t.Fatal(err)
	}
	entries, partial, err := l.read(t.Context(), root)
	if err != nil || partial {
		t.Fatalf("partial=%v err=%v", partial, err)
	}
	names := make([]string, len(entries))
	for i, item := range entries {
		names[i] = item.Path
	}
	return names
}
func TestProjectTreeSearch(t *testing.T) {
	root := t.TempDir()
	for _, path := range []string{"src/search/Index.ts", "src/main.ts", "node_modules/Index.ts", ".git/Index.ts", "src/.env", "a.go"} {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(root, path)), 0o700); err != nil {
			t.Fatal(err)
		}
		writeReviewFile(t, root, path, "file")
	}
	if err := os.Symlink(filepath.Join(root, "src", "search"), filepath.Join(root, "index-link")); err != nil {
		t.Fatal(err)
	}
	if got := treeNames(t, root, ProjectTreeQuery{DirectChildren: true}); !slices.Equal(got, []string{"src", "a.go"}) {
		t.Fatalf("root: %v", got)
	}
	if got := treeNames(t, root, ProjectTreeQuery{Directory: "src", DirectChildren: true}); !slices.Equal(got, []string{"src/search", "src/main.ts"}) {
		t.Fatalf("src: %v", got)
	}
	if got := treeNames(t, root, ProjectTreeQuery{Filter: "  InDeX "}); !slices.Equal(got, []string{"src/search/Index.ts"}) {
		t.Fatalf("filter: %v", got)
	}
}
func TestProjectTreeBounds(t *testing.T) {
	for _, path := range []string{"..", "/", "sub/../secret", "src/.git", "node_modules/files", "sub/.ssh", "a//b", "src/.env", "a\\b", "dir\x00"} {
		if _, err := parseTreeQuery(ProjectTreeQuery{Directory: path, DirectChildren: true}); err == nil {
			t.Fatalf("accepted %q", path)
		}
	}
	for _, q := range []ProjectTreeQuery{{}, {Filter: " "}, {Filter: "a", DirectChildren: true}, {Filter: "a", Directory: "b"}} {
		if _, err := parseTreeQuery(q); err == nil {
			t.Fatalf("accepted %+v", q)
		}
	}
	root := t.TempDir()
	writeReviewFile(t, root, "first", "one")
	writeReviewFile(t, root, "last", "two")
	query, err := parseTreeQuery(ProjectTreeQuery{Filter: "last"})
	if err != nil {
		t.Fatal(err)
	}
	query.remaining = 1
	if rows, partial, err := query.read(t.Context(), root); err != nil || !partial || len(rows) != 0 {
		t.Fatalf("truncated: %v %v %v", rows, partial, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, _, err := query.read(ctx, root); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled: %v", err)
	}
}
