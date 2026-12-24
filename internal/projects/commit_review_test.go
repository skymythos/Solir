package projects

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCommitReviewPinnedToLocalHistory(t *testing.T) {
	dir := t.TempDir()
	setupWorktreeTestRepo(t, dir)
	ctx := t.Context()
	first := strings.TrimSpace(runWorktreeTestGit(t, dir, "rev-parse", "HEAD"))
	empty, err := CommitParent(ctx, dir, first)
	if err != nil || empty == first || !isValidGitHexSHA(empty) {
		t.Fatalf("root parent %s: %v", empty, err)
	}
	runWorktreeTestGit(t, dir, "checkout", "-b", "other")
	runWorktreeTestGit(t, dir, "commit", "--allow-empty", "-m", "other")
	side := strings.TrimSpace(runWorktreeTestGit(t, dir, "rev-parse", "HEAD"))
	runWorktreeTestGit(t, dir, "checkout", "main")
	for _, ref := range []string{"HEAD", first[:9], side, "--all", strings.Repeat("0", 40)} {
		if _, err := CommitParent(ctx, dir, ref); err == nil {
			t.Fatalf("accepted %q", ref)
		}
	}
	const name = "file #2?.txt"
	if err := os.WriteFile(filepath.Join(dir, name), []byte("ok"), 0600); err != nil {
		t.Fatal(err)
	}
	runWorktreeTestGit(t, dir, "add", "--", name)
	runWorktreeTestGit(t, dir, "commit", "-m", "second")
	next := strings.TrimSpace(runWorktreeTestGit(t, dir, "rev-parse", "HEAD"))
	if parent, err := CommitParent(ctx, dir, next); err != nil || parent != first {
		t.Fatalf("parent %s: %v", parent, err)
	}
	runWorktreeTestGit(t, dir, "remote", "add", "origin", "git@github.com:team/repo.git")
	want := "https://github.com/team/repo/blob/" + next + "/file%20%232%3F.txt"
	if got, err := GitHubFile(ctx, dir, dir, name); err != nil || got != want {
		t.Fatalf("%s: %v", got, err)
	}
	for _, path := range []string{"missing", "../app.txt", ".git/config", ":(glob)*"} {
		if _, err := GitHubFile(ctx, dir, dir, path); err == nil {
			t.Fatalf("accepted %s", path)
		}
	}
	runWorktreeTestGit(t, dir, "remote", "set-url", "origin", "https://name@github.com/team/repo.git")
	if _, err := GitHubFile(ctx, dir, dir, "app.txt"); err == nil {
		t.Fatal("unsafe origin")
	}
}
