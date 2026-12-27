package isolation

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func testRunGit(ctx context.Context, dir string, args ...string) (string, error) {
	full := append([]string{"-C", dir}, args...)
	out, err := exec.CommandContext(ctx, "git", full...).CombinedOutput()
	return string(out), err
}

func initTestGitRepo(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("hello\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	for _, args := range [][]string{
		{"init", "-b", "main"},
		{"config", "user.email", "test@solir.local"},
		{"config", "user.name", "Solir Test"},
		{"add", "README.md"},
		{"commit", "-m", "initial commit"},
	} {
		if out, err := testRunGit(ctx, dir, args...); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
}

func TestWorktreeManagerCreateListDeleteWithinSandbox(t *testing.T) {
	root := t.TempDir()
	userHome := filepath.Join(root, "home")
	sandboxRoot := filepath.Join(root, "sandbox")
	repoDir := filepath.Join(root, "repo")
	if err := os.MkdirAll(userHome, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(sandboxRoot, 0o700); err != nil {
		t.Fatal(err)
	}
	initTestGitRepo(t, repoDir)

	mgr, err := NewWorktreeManager(sandboxRoot, userHome, testRunGit)
	if err != nil {
		t.Fatalf("NewWorktreeManager failed: %v", err)
	}

	ctx := context.Background()
	created, err := mgr.Create(ctx, WorktreeCreateSpec{
		ProjectID: "proj-alpha",
		RepoDir:   repoDir,
		Name:      "Feature UI",
		Branch:    "feat/ui-panel",
	})
	if err != nil {
		t.Fatalf("Create failed: %v", err)
	}
	if created.ID != "feature-ui" || created.ProjectID != "proj-alpha" {
		t.Fatalf("unexpected worktree identity: %+v", created)
	}
	if created.Branch != "feat/ui-panel" || created.HeadSHA == "" || created.IsMain || created.Dirty {
		t.Fatalf("unexpected created worktree metadata: %+v", created)
	}

	resolvedWorktreesRoot := sandbox.ResolveWithExistingAncestor(filepath.Join(sandboxRoot, "worktrees", "proj-alpha"))
	if !sandbox.IsStrictChildPath(resolvedWorktreesRoot, created.Path) {
		t.Fatalf("worktree path %q escaped %q", created.Path, resolvedWorktreesRoot)
	}

	if err := os.WriteFile(filepath.Join(created.Path, "README.md"), []byte("modified\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	listed, err := mgr.List(ctx, "proj-alpha", repoDir)
	if err != nil {
		t.Fatalf("List failed: %v", err)
	}
	if len(listed) != 2 {
		t.Fatalf("expected 2 worktrees (main + feature-ui), got %d: %+v", len(listed), listed)
	}
	var sawMain, sawFeature bool
	for _, item := range listed {
		if item.IsMain && item.ID == "main" {
			sawMain = true
		}
		if item.ID == "feature-ui" && !item.IsMain && item.Dirty && item.Branch == "feat/ui-panel" {
			sawFeature = true
		}
	}
	if !sawMain || !sawFeature {
		t.Fatalf("expected main and dirty feature-ui worktrees, got %+v", listed)
	}

	if _, _, err := mgr.Delete(ctx, WorktreeDeleteSpec{
		ProjectID:  "proj-alpha",
		RepoDir:    repoDir,
		WorktreeID: "feature-ui",
		Force:      false,
	}); err == nil {
		t.Fatal("expected non-force delete on dirty worktree to fail")
	}

	delID, delPath, err := mgr.Delete(ctx, WorktreeDeleteSpec{
		ProjectID:  "proj-alpha",
		RepoDir:    repoDir,
		WorktreeID: "feature-ui",
		Force:      true,
	})
	if err != nil {
		t.Fatalf("Delete failed: %v", err)
	}
	if delID != "feature-ui" || delPath != created.Path {
		t.Fatalf("unexpected delete response: id=%q path=%q", delID, delPath)
	}
	if _, statErr := os.Stat(created.Path); !os.IsNotExist(statErr) {
		t.Fatalf("expected worktree dir removed, stat err=%v", statErr)
	}

	afterList, err := mgr.List(ctx, "proj-alpha", repoDir)
	if err != nil {
		t.Fatalf("List after delete failed: %v", err)
	}
	if len(afterList) != 1 || !afterList[0].IsMain {
		t.Fatalf("expected only main worktree after delete, got %+v", afterList)
	}
}

func TestWorktreeManagerRejectsTraversalProtectedPathsAndSymlinkEscape(t *testing.T) {
	root := t.TempDir()
	userHome := filepath.Join(root, "home")
	sandboxRoot := filepath.Join(root, "sandbox")
	repoDir := filepath.Join(root, "repo")
	outsideDir := filepath.Join(root, "outside")
	for _, d := range []string{userHome, sandboxRoot, outsideDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	initTestGitRepo(t, repoDir)

	mgr, err := NewWorktreeManager(sandboxRoot, userHome, testRunGit)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	badCreates := []WorktreeCreateSpec{
		{ProjectID: "../escape", RepoDir: repoDir, Name: "ok"},
		{ProjectID: "proj/sub", RepoDir: repoDir, Name: "ok"},
		{ProjectID: "proj-1", RepoDir: repoDir, Name: "../escape"},
		{ProjectID: "proj-1", RepoDir: repoDir, Name: "a/b"},
		{ProjectID: "proj-1", RepoDir: repoDir, Name: ".ssh"},
		{ProjectID: "proj-1", RepoDir: repoDir, Name: ".env"},
		{ProjectID: "proj-1", RepoDir: repoDir, Name: "id_ed25519"},
		{ProjectID: "proj-1", RepoDir: repoDir, Name: "Desktop"},
		{ProjectID: "proj-1", RepoDir: repoDir, Name: "ok", Branch: "--orphan"},
		{ProjectID: "proj-1", RepoDir: repoDir, Name: "ok", BaseRef: "--upload-pack=sh"},
		{ProjectID: "proj-1", RepoDir: filepath.Join(userHome, ".ssh"), Name: "ok"},
	}
	for _, tc := range badCreates {
		if _, err := mgr.Create(ctx, tc); err == nil {
			t.Fatalf("expected Create to reject malicious spec %+v", tc)
		}
	}

	symlinkProjDir := filepath.Join(sandboxRoot, "worktrees", "proj-sym")
	if err := os.MkdirAll(filepath.Dir(symlinkProjDir), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideDir, symlinkProjDir); err != nil {
		t.Fatal(err)
	}
	if _, err := mgr.Create(ctx, WorktreeCreateSpec{
		ProjectID: "proj-sym",
		RepoDir:   repoDir,
		Name:      "escaped-wt",
	}); err == nil {
		t.Fatal("expected symlink project worktree root escape to be rejected")
	}

	badDeletes := []WorktreeDeleteSpec{
		{ProjectID: "proj-1", RepoDir: repoDir, WorktreeID: "main", Force: true},
		{ProjectID: "proj-1", RepoDir: repoDir, WorktreeID: "../outside", Force: true},
		{ProjectID: "proj-1", RepoDir: repoDir, Path: repoDir, Force: true},
		{ProjectID: "proj-1", RepoDir: repoDir, Path: outsideDir, Force: true},
		{ProjectID: "proj-1", RepoDir: repoDir, Path: filepath.Join(userHome, ".ssh"), Force: true},
		{ProjectID: "proj-sym", RepoDir: repoDir, WorktreeID: "escaped-wt", Force: true},
	}
	for _, tc := range badDeletes {
		if _, _, err := mgr.Delete(ctx, tc); err == nil {
			t.Fatalf("expected Delete to reject malicious spec %+v", tc)
		}
	}

	if entries, rErr := os.ReadDir(outsideDir); rErr != nil || len(entries) != 0 {
		t.Fatalf("outsideDir was modified: err=%v entries=%d", rErr, len(entries))
	}
	if _, statErr := os.Stat(outsideDir); statErr != nil {
		t.Fatalf("outsideDir should remain intact: %v", statErr)
	}
	if !strings.HasSuffix(mgr.WorktreesRoot(), string(filepath.Separator)+"worktrees") {
		t.Fatalf("unexpected WorktreesRoot: %s", mgr.WorktreesRoot())
	}
}

func TestForceDeletePreservesUnregisteredDirectory(t *testing.T) {
	root := t.TempDir()
	repo := filepath.Join(root, "repo")
	initTestGitRepo(t, repo)
	mgr, err := NewWorktreeManager(filepath.Join(root, "sandbox"), filepath.Join(root, "home"), testRunGit)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(mgr.WorktreesRoot(), "proj-1", "manual")
	if err := os.MkdirAll(path, 0o700); err != nil {
		t.Fatal(err)
	}
	sentinel := filepath.Join(path, "keep.txt")
	if err := os.WriteFile(sentinel, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := mgr.Delete(t.Context(), WorktreeDeleteSpec{ProjectID: "proj-1", RepoDir: repo, Force: true, Path: path}); err == nil {
		t.Fatal("deleting a directory unknown to git must fail")
	}
	if _, err := os.Stat(sentinel); err != nil {
		t.Fatal(err)
	}
}
