package projects

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
)

func versionRepo(t *testing.T) (string, string) {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	setupWorktreeTestRepo(t, dir)
	return dir, ResolveGitHead(t.Context(), dir)
}

func reviewed(t *testing.T, dir, base string) ReviewVersion {
	t.Helper()
	v, err := ReadReviewVersion(t.Context(), dir, base)
	if err != nil || len(v.Revision) != 64 {
		t.Fatalf("no revision: %v %v", v, err)
	}
	return v
}

func TestReviewBindsContentsIndexAndHead(t *testing.T) {
	dir, base := versionRepo(t)
	const path = "app.txt"
	writeReviewFile(t, dir, path, "a1\n")
	v := reviewed(t, dir, base)
	if next := reviewed(t, dir, base); next.Revision != v.Revision {
		t.Fatal("unstable review")
	}
	for _, paths := range [][]string{nil, {path, path}, {"."}, {"*.txt"}, {"../app.txt"}, {".env"}, {":(glob)app*"}} {
		if v.CheckPaths(paths, true, true) == nil {
			t.Fatalf("allowed %v", paths)
		}
	}
	writeReviewFile(t, dir, path, "a2\n")
	changed := reviewed(t, dir, base)
	if changed.Revision == v.Revision {
		t.Fatal("same length edit missed")
	}
	runWorktreeTestGit(t, dir, "add", "--", path)
	staged := reviewed(t, dir, base)
	if staged.Revision == changed.Revision || staged.CheckPaths([]string{path}, false, false) != nil {
		t.Fatal("index change missed")
	}
	writeReviewFile(t, dir, path, "a3\n")
	mixed := reviewed(t, dir, base)
	if mixed.Revision == staged.Revision {
		t.Fatal("worktree change missed")
	}
	if _, err := staged.Commit(t.Context(), dir, "stale", nil); err == nil {
		t.Fatal("committed stale version")
	}
	if _, err := mixed.Commit(t.Context(), dir, "commit only the index", nil); err != nil {
		t.Fatal(err)
	}
	if data := runWorktreeTestGit(t, dir, "show", "HEAD:app.txt"); data != "a2\n" {
		t.Fatalf("wrong commit %q", data)
	}
	if next := reviewed(t, dir, base); next.Revision == changed.Revision || next.Status.HeadSHA == base {
		t.Fatal("head change missed")
	}
}

func TestReviewCommitFailurePreservesIndex(t *testing.T) {
	dir, base := versionRepo(t)
	writeReviewFile(t, dir, "app.txt", "index\n")
	runWorktreeTestGit(t, dir, "add", "app.txt")
	writeReviewFile(t, dir, "draft", "extra\n")
	before := reviewed(t, dir, base)
	headLock := filepath.Join(dir, ".git", "HEAD.lock")
	if err := os.WriteFile(headLock, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := before.Commit(t.Context(), dir, "include selected", []string{"draft"}); err == nil {
		t.Fatal("commit should fail")
	}
	if err := os.Remove(headLock); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, ".git", "index.lock")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("left a lock: %v", err)
	}
	if next := reviewed(t, dir, base); next.Revision != before.Revision {
		t.Fatal("failed commit changed index or HEAD")
	}
	if _, err := before.Commit(t.Context(), dir, "include selected", []string{"draft"}); err != nil {
		t.Fatal(err)
	}
	if next := reviewed(t, dir, base); len(next.Status.Files) > 0 {
		t.Fatalf("wrong index after retry: %v", next)
	}
}

func TestReviewRejectsUnverifiableChanges(t *testing.T) {
	dir, base := versionRepo(t)
	deny := func() {
		t.Helper()
		if _, err := ReadReviewVersion(t.Context(), dir, base); err == nil {
			t.Fatal("unexpected writable version")
		}
	}
	if _, err := ReadReviewVersion(t.Context(), dir, "HEAD"); err == nil {
		t.Fatal("accepted arbitrary base")
	}
	path := filepath.Join(dir, "link")
	if err := os.Symlink("app.txt", path); err != nil {
		t.Fatal(err)
	}
	deny()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	writeReviewFile(t, dir, ".env", "sensitive")
	deny()
	if err := os.Remove(filepath.Join(dir, ".env")); err != nil {
		t.Fatal(err)
	}
	writeReviewFile(t, dir, "large", "")
	if err := os.Truncate(filepath.Join(dir, "large"), maxReviewBytes+1); err != nil {
		t.Fatal(err)
	}
	deny()
}
