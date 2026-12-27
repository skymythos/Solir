package projects

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestWorkspaceScopesSecurityAndRevision(t *testing.T) {
	tmp := t.TempDir()
	solirHome := filepath.Join(tmp, "solir-home")
	repoDir := filepath.Join(tmp, "repo")
	outsideFile := filepath.Join(tmp, "secret.txt")

	if err := os.MkdirAll(filepath.Join(repoDir, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(repoDir, "node_modules", "pkg"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "src", "main.go"), []byte("package main\nfunc main() {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "node_modules", "pkg", "index.js"), []byte("ignored"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(outsideFile, []byte("top-secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	_ = os.Symlink(outsideFile, filepath.Join(repoDir, "escape.txt"))

	// Initialize git repo for ProjectDiff test.
	runGitCmd := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", repoDir}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
		}
	}
	runGitCmd("init", "-b", "main")
	runGitCmd("config", "user.email", "test@solir.local")
	runGitCmd("config", "user.name", "Solir Test")
	runGitCmd("add", "src/main.go")
	runGitCmd("commit", "-m", "init")

	mgr := NewManager(solirHome, func(id, sessionID string) (string, error) {
		if id == "proj-1" && sessionID == "" {
			return repoDir, nil
		}
		return "", errors.New("workspace unavailable")
	})
	for _, id := range []string{"unknown", "quick-chat"} {
		if _, _, _, err := mgr.ListWorkspaceFiles(id, "project", ""); err == nil {
			t.Fatalf("unconfigured project %q resolved", id)
		}
	}
	if _, _, _, err := mgr.ListWorkspaceFiles("proj-1", "project", "missing"); err == nil {
		t.Fatal("missing worktree resolved to project root")
	}

	// 1. Project scope listing skips node_modules and symlinks, includes src/main.go.
	entries, truncated, rootPath, err := mgr.ListWorkspaceFiles("proj-1", "project", "")
	if err != nil {
		t.Fatalf("ListWorkspaceFiles project failed: %v", err)
	}
	if truncated {
		t.Fatalf("expected truncated=false")
	}
	if rootPath == "" {
		t.Fatalf("expected non-empty rootPath")
	}
	var sawMain, sawNodeModules, sawEscape bool
	for _, e := range entries {
		switch e.Path {
		case "src/main.go":
			sawMain = e.Kind == "file" && e.Text && e.Revision != ""
		case "node_modules/pkg/index.js":
			sawNodeModules = true
		case "escape.txt":
			sawEscape = true
		}
	}
	if !sawMain || sawNodeModules || sawEscape {
		t.Fatalf("unexpected project entries: sawMain=%v sawNodeModules=%v sawEscape=%v entries=%+v", sawMain, sawNodeModules, sawEscape, entries)
	}

	// 2. Traversal & symlink escape rejection.
	if _, _, err := mgr.ReadWorkspaceFile("proj-1", "project", "", "../secret.txt", 0); err == nil {
		t.Fatalf("expected traversal to fail")
	}
	if _, _, err := mgr.ReadWorkspaceFile("proj-1", "project", "", "escape.txt", 0); err == nil {
		t.Fatalf("expected symlink read to fail")
	}

	// 3. Optimistic revision check & conflict.
	created, err := mgr.WriteWorkspaceFile("proj-1", "artifacts", "", "docs/report.md", []byte("# v1\n"), "")
	if err != nil {
		t.Fatalf("WriteWorkspaceFile v1 failed: %v", err)
	}
	if created.Revision == "" || !created.Text || created.MediaType == "" {
		t.Fatalf("unexpected created metadata: %+v", created)
	}
	v2, err := mgr.WriteWorkspaceFile("proj-1", "artifacts", "", "docs/report.md", []byte("# v2\n"), created.Revision)
	if err != nil {
		t.Fatalf("WriteWorkspaceFile v2 with matching revision failed: %v", err)
	}
	if _, err := mgr.WriteWorkspaceFile("proj-1", "artifacts", "", "docs/report.md", []byte("# stale\n"), created.Revision); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("expected ErrRevisionConflict, got %v", err)
	}
	if v2.Revision == "" {
		t.Fatalf("expected updated revision")
	}

	// 4. Mkdir, rename, raw open (binary PDF), and delete.
	if _, err := mgr.CreateWorkspaceDir("proj-1", "inputs", "", "specs/sub"); err != nil {
		t.Fatalf("CreateWorkspaceDir failed: %v", err)
	}
	if _, err := mgr.RenameWorkspacePath("proj-1", "artifacts", "", "docs/report.md", "docs/final.md"); err != nil {
		t.Fatalf("RenameWorkspacePath failed: %v", err)
	}
	pdfBytes := []byte("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")
	pdfEntry, err := mgr.WriteWorkspaceFile("proj-1", "artifacts", "", "deck.pdf", pdfBytes, "")
	if err != nil {
		t.Fatalf("WriteWorkspaceFile pdf failed: %v", err)
	}
	if pdfEntry.Text || pdfEntry.MediaType != "application/pdf" {
		t.Fatalf("unexpected pdf metadata: %+v", pdfEntry)
	}
	rawF, rawEntry, err := mgr.OpenWorkspaceFileForRaw("proj-1", "artifacts", "", "deck.pdf")
	if err != nil {
		t.Fatalf("OpenWorkspaceFileForRaw failed: %v", err)
	}
	_ = rawF.Close()
	if rawEntry.MediaType != "application/pdf" {
		t.Fatalf("expected application/pdf, got %q", rawEntry.MediaType)
	}
	if err := mgr.DeleteWorkspacePath("proj-1", "artifacts", "", "docs/final.md"); err != nil {
		t.Fatalf("DeleteWorkspacePath failed: %v", err)
	}

	// 5. ProjectDiff detects modified tracked file.
	if err := os.WriteFile(filepath.Join(repoDir, "src", "main.go"), []byte("package main\nfunc main() { println(\"hi\") }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, files := CollectWorktreeDiff(context.Background(), repoDir, "")
	var sawDiffMain bool
	for _, f := range files {
		if f.Path == "src/main.go" && f.Added == 1 && f.Deleted == 1 {
			sawDiffMain = true
		}
	}
	if !sawDiffMain {
		t.Fatalf("unexpected diff: %+v", files)
	}
}

func TestRawReadSelectsRegularIndex(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	mgr := NewManager(t.TempDir(), func(string, string) (string, error) { return root, nil })
	writeReviewFile(t, outside, "index.html", "secret")
	if err := os.Symlink(filepath.Join(outside, "index.html"), filepath.Join(root, "index.html")); err != nil {
		t.Fatal(err)
	}
	if _, _, err := mgr.OpenWorkspaceFileForRaw("p", "project", "", ""); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("served symlink index: %v", err)
	}
	writeReviewFile(t, root, "index.htm", "hello")
	f, entry, err := mgr.OpenWorkspaceFileForRaw("p", "project", "", "")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	data := make([]byte, 5)
	if n, err := f.Read(data); err != nil || n != 5 || string(data) != "hello" || entry.Path != "index.htm" {
		t.Fatalf("read %q (%v) err %v", data, entry, err)
	}
	if _, _, err := mgr.ReadWorkspaceFile("p", "project", "", "", 50); err == nil {
		t.Fatal("ordinary read served a directory")
	}
	got, metadata, err := mgr.ReadWorkspaceFile("p", "project", "", "index.htm", 3)
	if err != nil || string(got) != "hel" || metadata.Revision != entry.Revision || metadata.Size != entry.Size {
		t.Fatalf("bounded read %q (%v) err %v", got, metadata, err)
	}
}
