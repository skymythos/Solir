package projects

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func baselineRepo(t *testing.T) string {
	t.Helper()
	repo, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	setupWorktreeTestRepo(t, repo)
	return repo
}

func writeBaselineFixture(t *testing.T, dir, name, data string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
}

func baselineContent(t *testing.T, dir, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestBaselineCurrentAndHeadPreserveOriginalIndex(t *testing.T) {
	repo := baselineRepo(t)
	writeBaselineFixture(t, repo, "app.txt", "staged")
	runWorktreeTestGit(t, repo, "add", "app.txt")
	writeBaselineFixture(t, repo, "app.txt", "disk")
	writeBaselineFixture(t, repo, ".gitignore", "ignored*")
	writeBaselineFixture(t, repo, "ignored.txt", "ignored")
	writeBaselineFixture(t, repo, ".env.local", "secret")
	writeBaselineFixture(t, repo, "chosen file", "selected")
	writeBaselineFixture(t, repo, "skipped", "no")
	index := baselineContent(t, repo, ".git/index")
	base, err := InspectBaseline(t.Context(), repo)
	if err != nil {
		t.Fatal(err)
	}
	if base.Status.Branch != "main" || len(base.Status.Files) != 4 {
		t.Fatalf("status %+v", base.Status)
	}
	for _, tc := range []struct {
		mode, app string
		selected  []string
	}{
		{"current", "disk", []string{"chosen file"}},
		{"head", "v1\n", nil},
	} {
		dest := t.TempDir()
		sha, err := base.Materialize(t.Context(), repo, dest, tc.mode, "feature/example", tc.selected)
		if err != nil {
			t.Fatal(err)
		}
		if sha == "" || strings.TrimSpace(runWorktreeTestGit(t, dest, "status", "--porcelain")) != "" {
			t.Fatal("private baseline missing or dirty")
		}
		if string(baselineContent(t, dest, "app.txt")) != tc.app {
			t.Fatalf("wrong version in %s", tc.mode)
		}
		if tc.mode == "current" && string(baselineContent(t, dest, "chosen file")) != "selected" {
			t.Fatal("selected file missing")
		}
		for _, name := range []string{".env.local", "skipped", "ignored.txt", ".gitignore"} {
			if _, err := os.Lstat(filepath.Join(dest, name)); !os.IsNotExist(err) {
				t.Fatalf("unexpected file %q", name)
			}
		}
	}
	if !bytes.Equal(index, baselineContent(t, repo, ".git/index")) || string(baselineContent(t, repo, "app.txt")) != "disk" {
		t.Fatal("source changed")
	}
}

func TestBaselineRejectsUnreviewedChanges(t *testing.T) {
	repo := baselineRepo(t)
	writeBaselineFixture(t, repo, "new.txt", "a")
	b, err := InspectBaseline(t.Context(), repo)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"../app.txt", ".env.local", "app.txt"} {
		if _, err := b.Materialize(t.Context(), repo, t.TempDir(), "current", "feature/example", []string{p}); err == nil {
			t.Fatalf("accepted %s", p)
		}
	}
	writeBaselineFixture(t, repo, "new.txt", "b")
	if _, err := b.Materialize(t.Context(), repo, t.TempDir(), "current", "feature/example", []string{"new.txt"}); err == nil {
		t.Fatal("accepted stale snapshot")
	}
	if err := os.Symlink(filepath.Join(repo, "app.txt"), filepath.Join(repo, "alias")); err != nil {
		t.Fatal(err)
	}
	base, err := InspectBaseline(t.Context(), repo)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := base.Materialize(t.Context(), repo, t.TempDir(), "current", "feature/example", []string{"alias"}); err == nil {
		t.Fatal("selected symbolic link")
	}
}

func TestBaselineProtectedSourcesUnavailableToWorkspace(t *testing.T) {
	repo := baselineRepo(t)
	writeBaselineFixture(t, repo, ".env.local", "secret")
	if err := os.Symlink(filepath.Join(repo, ".git"), filepath.Join(repo, "alias")); err != nil {
		t.Fatal(err)
	}
	mgr := NewManager(t.TempDir(), func(string, string) (string, error) { return repo, nil })
	for _, name := range []string{".git/config", "alias/config", ".env.local"} {
		if _, _, _, err := mgr.resolveWorkspacePath("p", scopeProject, "s", name, false); err == nil {
			t.Fatalf("allowed %s", name)
		}
	}
	_, files := CollectWorktreeDiff(t.Context(), repo, "")
	for _, file := range files {
		if file.Path == ".env.local" || strings.Contains(file.Patch, "secret") {
			t.Fatal("revealed protected file")
		}
	}
}
