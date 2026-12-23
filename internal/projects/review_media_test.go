package projects

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestReviewMediaUsesTheSelectedComparison(t *testing.T) {
	dir := t.TempDir()
	setupWorktreeTestRepo(t, dir)
	const name = "Cover [final] 1.pdf"
	const original = "%PDF-1.7\ninitial"
	const staged = "%PDF-1.7\nstaged"
	const working = "%PDF-1.7\nworking"
	writeReviewFile(t, dir, name, original)
	runWorktreeTestGit(t, dir, "--literal-pathspecs", "add", "--", name)
	runWorktreeTestGit(t, dir, "commit", "-m", "add original")
	runWorktreeTestGit(t, dir, "branch", "before")
	base := strings.TrimSpace(runWorktreeTestGit(t, dir, "rev-parse", "HEAD"))
	writeReviewFile(t, dir, name, staged)
	runWorktreeTestGit(t, dir, "--literal-pathspecs", "add", "--", name)
	writeReviewFile(t, dir, name, working)
	expect := func(source, branch, before, after string) {
		t.Helper()
		result, err := ReviewFileMedia(t.Context(), dir, base, name, ReviewOptions{Source: source, BaseBranch: branch})
		if err != nil || string(result.Before) != before || string(result.After) != after || result.MediaType != "application/pdf" {
			t.Fatalf("%s %+v: %v", source, result, err)
		}
	}
	expect("staged", "", original, staged)
	expect("unstaged", "", staged, working)
	expect("working", "", original, working)
	runWorktreeTestGit(t, dir, "commit", "-m", "accept staged copy")
	expect("branch", "before", original, staged)
	expect("session", "", original, working)
	expect("working", "", staged, working)
	if err := os.Remove(filepath.Join(dir, name)); err != nil {
		t.Fatal(err)
	}
	expect("unstaged", "", staged, "")
}

func TestReviewMediaBoundsAndPaths(t *testing.T) {
	dir := t.TempDir()
	setupWorktreeTestRepo(t, dir)
	const png = "\x89PNG\r\n\x1a\nsample"
	writeReviewFile(t, dir, "art.png", png)
	get := func(path, scope string) (ReviewMedia, error) {
		return ReviewFileMedia(t.Context(), dir, "", path, ReviewOptions{Source: scope})
	}
	result, err := get("art.png", "unstaged")
	if err != nil || result.Before != nil || string(result.After) != png || result.MediaType != "image/png" {
		t.Fatalf("untracked media: %+v %v", result, err)
	}
	if _, err = get("art.png", "staged"); err == nil {
		t.Fatal("untracked art in staged preview")
	}
	runWorktreeTestGit(t, dir, "add", "art.png")
	result, err = get("art.png", "staged")
	if err != nil || result.Before != nil || string(result.After) != png {
		t.Fatalf("staged media: %+v %v", result, err)
	}
	if _, err = get("art.png", "unstaged"); err == nil {
		t.Fatal("unchanged file")
	}
	writeReviewFile(t, dir, "replacement.pdf", png)
	writeReviewFile(t, dir, "bad.jpg", "text")
	writeReviewFile(t, dir, "too large.png", png+strings.Repeat("x", reviewLimit))
	if err := os.Symlink("art.png", filepath.Join(dir, "link.png")); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"bad.jpg", "../art.png", ".git/art.png", "replacement.pdf", "link.png", "too large.png", "art.*", "art.txt", "HEAD:art.png"} {
		if _, err := get(path, "working"); err == nil {
			t.Fatalf("allowed %q", path)
		}
	}
	runWorktreeTestGit(t, dir, "add", "link.png")
	if _, err := get("link.png", "staged"); err == nil {
		t.Fatal("staged symlink was allowed")
	}
}
