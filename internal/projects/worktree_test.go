package projects

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/isolation"
)

func setupWorktreeTestRepo(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "app.txt"), []byte("v1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runWorktreeTestGit(t, dir, "init", "-b", "main")
	runWorktreeTestGit(t, dir, "config", "user.email", "test@solir.local")
	runWorktreeTestGit(t, dir, "config", "user.name", "Solir Test")
	runWorktreeTestGit(t, dir, "add", "app.txt")
	runWorktreeTestGit(t, dir, "commit", "-m", "initial")
}

func runWorktreeTestGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	out, err := RunGit(t.Context(), dir, args...)
	if err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, out)
	}
	return out
}

func createTestWorktree(t *testing.T, repoDir string) (*isolation.WorktreeManager, isolation.WorktreeInfo) {
	t.Helper()
	root := t.TempDir()
	mgr, err := isolation.NewWorktreeManager(root, filepath.Join(root, "home"), RunGit)
	if err != nil {
		t.Fatal(err)
	}
	info, err := mgr.Create(t.Context(), isolation.WorktreeCreateSpec{ProjectID: "proj-1", RepoDir: repoDir, Name: "sess-12345678"})
	if err != nil {
		t.Fatal(err)
	}
	return mgr, info
}

func TestPrepareCollectMergeAndCleanupWorktree(t *testing.T) {
	tmp := t.TempDir()
	repoDir := filepath.Join(tmp, "repo")
	setupWorktreeTestRepo(t, repoDir)

	ctx := context.Background()
	mgr, info := createTestWorktree(t, repoDir)
	wtPath, branch, baseCommit := info.Path, info.Branch, info.HeadSHA
	if !strings.HasPrefix(branch, "solir/") || baseCommit == "" {
		t.Fatalf("unexpected worktree metadata: %+v", info)
	}

	// 1. Committed change inside worktree
	if err := os.WriteFile(filepath.Join(wtPath, "committed.txt"), []byte("committed\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runWorktreeTestGit(t, wtPath, "config", "user.email", "worker@solir.local")
	runWorktreeTestGit(t, wtPath, "config", "user.name", "Solir Worker")
	runWorktreeTestGit(t, wtPath, "add", "committed.txt")
	runWorktreeTestGit(t, wtPath, "commit", "-m", "worker commit")

	// 2. Modified tracked file (unstaged) + untracked file
	if err := os.WriteFile(filepath.Join(wtPath, "app.txt"), []byte("v1\nv2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wtPath, "untracked.txt"), []byte("fresh\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	_, diffFiles := CollectWorktreeDiff(ctx, wtPath, baseCommit)
	found := map[string]bool{}
	for _, f := range diffFiles {
		found[f.Path] = true
	}
	for _, want := range []string{"committed.txt", "app.txt", "untracked.txt"} {
		if !found[want] {
			t.Fatalf("expected %q in CollectWorktreeDiff output, got %+v", want, diffFiles)
		}
	}

	patch, err := SnapshotThread(ctx, wtPath, baseCommit)
	if err != nil {
		t.Fatal(err)
	}
	candidate := VerificationBranch{Name: "feature/solir-verify-test", Target: "main", Head: baseCommit}
	scratch := t.TempDir()
	if err = candidate.Assemble(ctx, repoDir, scratch, []ThreadPatch{patch}); err != nil {
		t.Fatal(err)
	}
	if ResolveGitHead(ctx, repoDir) != baseCommit {
		t.Fatal("target changed before confirmation")
	}
	if _, err = os.Stat(filepath.Join(scratch, "untracked.txt")); err != nil {
		t.Fatal(err)
	}
	if err = candidate.Merge(ctx, repoDir); err != nil {
		t.Fatal(err)
	}
	if candidate.Merge(ctx, repoDir) == nil {
		t.Fatal("replayed merge")
	}
	gotApp, err := os.ReadFile(filepath.Join(repoDir, "app.txt"))
	if err != nil || string(gotApp) != "v1\nv2\n" {
		t.Fatalf("expected merged app.txt in main repo, got %q (err=%v)", string(gotApp), err)
	}
	if _, err := os.Stat(filepath.Join(repoDir, "untracked.txt")); err != nil {
		t.Fatalf("expected untracked.txt merged into main repo: %v", err)
	}
	if status := strings.TrimSpace(runWorktreeTestGit(t, repoDir, "status", "--porcelain")); status != "" {
		t.Fatalf("expected clean main repo after squash merge, got %q", status)
	}

	if status := runWorktreeTestGit(t, wtPath, "status", "--porcelain"); status == "" {
		t.Fatal("worker edits must remain private")
	}
	runWorktreeTestGit(t, wtPath, "add", "-A")
	runWorktreeTestGit(t, wtPath, "commit", "-m", "test: save worker changes")
	if _, _, err := mgr.Delete(ctx, isolation.WorktreeDeleteSpec{
		ProjectID: info.ProjectID, RepoDir: repoDir, Path: wtPath, SessionBranch: branch,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(wtPath); !os.IsNotExist(err) {
		t.Fatalf("expected worktree dir removed, got err=%v", err)
	}
	branches := runWorktreeTestGit(t, repoDir, "branch", "--list", branch)
	if strings.TrimSpace(branches) != "" {
		t.Fatalf("expected branch %q deleted, got %q", branch, branches)
	}
}

func TestVerificationRejectsTargetDrift(t *testing.T) {
	repo := filepath.Join(t.TempDir(), "repo")
	setupWorktreeTestRepo(t, repo)
	ctx := t.Context()
	_, info := createTestWorktree(t, repo)
	if err := os.WriteFile(filepath.Join(info.Path, "app.txt"), []byte("new"), 0644); err != nil {
		t.Fatal(err)
	}
	patch, err := SnapshotThread(ctx, info.Path, info.HeadSHA)
	if err != nil {
		t.Fatal(err)
	}
	b := VerificationBranch{Name: "feature/solir-verify-drift", Target: "main", Head: info.HeadSHA}
	if err = b.Assemble(ctx, repo, t.TempDir(), []ThreadPatch{patch}); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(repo, "app.txt"), []byte("mine"), 0644); err != nil {
		t.Fatal(err)
	}
	if b.Merge(ctx, repo) == nil {
		t.Fatal("dirty target")
	}
	runWorktreeTestGit(t, repo, "commit", "-am", "test: move base")
	if b.Merge(ctx, repo) == nil {
		t.Fatal("stale target")
	}
	data, err := os.ReadFile(filepath.Join(repo, "app.txt"))
	if err != nil || string(data) != "mine" {
		t.Fatal("lost project edit")
	}
}

func TestRecoverVerificationPreservesUnrelatedEdits(t *testing.T) {
	ctx := t.Context()
	repo := filepath.Join(t.TempDir(), "repo")
	setupWorktreeTestRepo(t, repo)
	_, info := createTestWorktree(t, repo)
	write := func(dir, name, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
	}
	write(info.Path, "added.txt", "verified")
	patch, err := SnapshotThread(ctx, info.Path, info.HeadSHA)
	if err != nil {
		t.Fatal(err)
	}
	b := VerificationBranch{Name: "feature/solir-verify-read", Target: "main", Head: info.HeadSHA}
	if err = b.Assemble(ctx, repo, t.TempDir(), []ThreadPatch{patch}); err != nil {
		t.Fatal(err)
	}
	write(repo, "app.txt", "staged")
	runWorktreeTestGit(t, repo, "add", "app.txt")
	write(repo, "app.txt", "my edit")
	write(repo, "notes.txt", "mine")
	got, err := FindVerification(ctx, repo, "")
	if err != nil || got != b {
		t.Fatalf("recover: %v, %v", got, err)
	}
	actual, err := got.ReviewPatch(ctx, repo)
	if err != nil || actual.Diff != patch.Diff {
		t.Fatal("review included unrelated edits")
	}
	runWorktreeTestGit(t, repo, "branch", "feature/solir-verify-second", b.Commit)
	if _, err = FindVerification(ctx, repo, ""); err == nil {
		t.Fatal("ambiguous candidate")
	}
	if _, err = FindVerification(ctx, repo, b.Name); err != nil {
		t.Fatal(err)
	}
	before := runWorktreeTestGit(t, repo, "status", "--porcelain")
	if err = got.Merge(ctx, repo); err != nil {
		t.Fatal(err)
	}
	if runWorktreeTestGit(t, repo, "show", ":app.txt") != "staged" {
		t.Fatal("lost staged edit")
	}
	if after := runWorktreeTestGit(t, repo, "status", "--porcelain"); after != before {
		t.Fatal("unrelated work changed")
	}
	for name, want := range map[string]string{"app.txt": "my edit", "added.txt": "verified", "notes.txt": "mine"} {
		data, err := os.ReadFile(filepath.Join(repo, name))
		if err != nil || string(data) != want {
			t.Fatalf("unexpected contents of %s", name)
		}
	}
}

func TestWorktreeManifestDistinguishesEmptyFromMissingEvidence(t *testing.T) {
	repo := t.TempDir()
	setupWorktreeTestRepo(t, repo)
	if diff := ReadWorktreeDiff(t.Context(), repo, "HEAD"); !diff.Complete || len(diff.Files) != 0 {
		t.Fatalf("clean repository: %+v", diff)
	}
	if diff := ReadWorktreeDiff(t.Context(), repo, "missing-base"); diff.Complete {
		t.Fatalf("missing baseline counted as clean: %+v", diff)
	}
	if diff := ReadWorktreeDiff(t.Context(), "", "HEAD"); diff.Complete {
		t.Fatalf("missing worktree counted as clean: %+v", diff)
	}
}
