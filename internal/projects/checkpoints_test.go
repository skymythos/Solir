package projects

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCreateGitCheckpointNonGitDirReturnsGracefully(t *testing.T) {
	ctx := context.Background()
	nonGitDir := t.TempDir()

	treeSHA, refName, ok, err := CreateGitCheckpoint(ctx, nonGitDir, "sess-1", "run-1")
	if err != nil {
		t.Fatalf("unexpected error for non-git dir: %v", err)
	}
	if ok || treeSHA != "" || refName != "" {
		t.Fatalf("expected ok=false and empty outputs, got ok=%v tree=%q ref=%q", ok, treeSHA, refName)
	}

	treeSHA, refName, ok, err = CreateGitCheckpoint(ctx, "", "sess-1", "run-1")
	if err != nil || ok || treeSHA != "" || refName != "" {
		t.Fatalf("expected graceful false for blank dir, got ok=%v tree=%q ref=%q err=%v", ok, treeSHA, refName, err)
	}
}

func TestCreateAndRestoreGitCheckpointPreservesIndexStashAndIgnoredFiles(t *testing.T) {
	ctx := context.Background()
	dir := initGitOpsTestRepo(t)

	if err := os.WriteFile(filepath.Join(dir, ".gitignore"), []byte("*.ignored\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "tracked.txt"), []byte("v1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := RunGit(ctx, dir, "add", ".gitignore", "tracked.txt"); err != nil {
		t.Fatalf("git add: %v (%s)", err, out)
	}
	if out, err := RunGit(ctx, dir, "commit", "-m", "add tracked and gitignore"); err != nil {
		t.Fatalf("git commit: %v (%s)", err, out)
	}

	if err := os.WriteFile(filepath.Join(dir, "tracked.txt"), []byte("stashed-work\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := RunGit(ctx, dir, "stash", "push", "-m", "user-own-stash"); err != nil {
		t.Fatalf("git stash push: %v (%s)", err, out)
	}
	stashBefore, err := RunGit(ctx, dir, "stash", "list")
	if err != nil {
		t.Fatalf("git stash list before: %v", err)
	}

	if err := os.WriteFile(filepath.Join(dir, "staged.txt"), []byte("user-staged\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := RunGit(ctx, dir, "add", "staged.txt"); err != nil {
		t.Fatalf("git add staged.txt: %v (%s)", err, out)
	}
	if err := os.WriteFile(filepath.Join(dir, "untracked_before.txt"), []byte("keep-me\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "cache.ignored"), []byte("do-not-delete\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	indexBefore, err := os.ReadFile(filepath.Join(dir, ".git", "index"))
	if err != nil {
		t.Fatalf("read .git/index before: %v", err)
	}

	treeSHA, refName, ok, err := CreateGitCheckpoint(ctx, dir, "sess/alpha..1", "run:100")
	if err != nil {
		t.Fatalf("CreateGitCheckpoint: %v", err)
	}
	if !ok || !isValidGitHexSHA(treeSHA) {
		t.Fatalf("expected valid checkpoint treeSHA, got ok=%v tree=%q", ok, treeSHA)
	}
	if refName != "refs/solir/checkpoints/sess_alpha__1/run_100" {
		t.Fatalf("unexpected refName %q", refName)
	}

	indexAfter, err := os.ReadFile(filepath.Join(dir, ".git", "index"))
	if err != nil {
		t.Fatalf("read .git/index after: %v", err)
	}
	if !bytes.Equal(indexBefore, indexAfter) {
		t.Fatalf("expected CreateGitCheckpoint not to mutate real .git/index")
	}

	stashAfterCreate, err := RunGit(ctx, dir, "stash", "list")
	if err != nil || stashAfterCreate != stashBefore {
		t.Fatalf("expected git stash list untouched after CreateGitCheckpoint: before=%q after=%q err=%v", stashBefore, stashAfterCreate, err)
	}
	if out, err := RunGit(ctx, dir, "show-ref", "--verify", "--quiet", refName); err != nil {
		t.Fatalf("expected hidden ref %q to exist: %v (%s)", refName, err, out)
	}

	if err := os.WriteFile(filepath.Join(dir, "tracked.txt"), []byte("agent-modified\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(dir, "untracked_before.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "agent_added.txt"), []byte("junk\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "agent_dir"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "agent_dir", "nested.txt"), []byte("nested-junk\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	restoredCount, err := RestoreGitCheckpoint(ctx, dir, treeSHA)
	if err != nil {
		t.Fatalf("RestoreGitCheckpoint: %v", err)
	}
	if restoredCount < 4 {
		t.Fatalf("expected at least 4 restored/cleaned files, got %d", restoredCount)
	}

	trackedData, err := os.ReadFile(filepath.Join(dir, "tracked.txt"))
	if err != nil || string(trackedData) != "v1\n" {
		t.Fatalf("expected tracked.txt restored to v1, got %q err=%v", string(trackedData), err)
	}
	keptData, err := os.ReadFile(filepath.Join(dir, "untracked_before.txt"))
	if err != nil || string(keptData) != "keep-me\n" {
		t.Fatalf("expected untracked_before.txt restored, got %q err=%v", string(keptData), err)
	}
	if _, err := os.Stat(filepath.Join(dir, "agent_added.txt")); !os.IsNotExist(err) {
		t.Fatalf("expected agent_added.txt removed, stat err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "agent_dir")); !os.IsNotExist(err) {
		t.Fatalf("expected agent_dir removed, stat err=%v", err)
	}
	ignoredData, err := os.ReadFile(filepath.Join(dir, "cache.ignored"))
	if err != nil || string(ignoredData) != "do-not-delete\n" {
		t.Fatalf("expected ignored file preserved, got %q err=%v", string(ignoredData), err)
	}
	stashAfterRestore, err := RunGit(ctx, dir, "stash", "list")
	if err != nil || stashAfterRestore != stashBefore {
		t.Fatalf("expected git stash list untouched after RestoreGitCheckpoint: before=%q after=%q err=%v", stashBefore, stashAfterRestore, err)
	}
}

func TestRestoreGitCheckpointRejectsInvalidSHAAndSupportsWorktrees(t *testing.T) {
	ctx := context.Background()
	repoDir := initGitOpsTestRepo(t)

	if _, err := RestoreGitCheckpoint(ctx, repoDir, "--bad-flag"); err == nil {
		t.Fatal("expected invalid treeSHA to fail")
	}
	if _, err := RestoreGitCheckpoint(ctx, repoDir, strings.Repeat("a", 40)); err == nil {
		t.Fatal("expected unknown treeSHA to fail")
	}

	wtBase := filepath.Join(t.TempDir(), "worktrees")
	wtDir, mode, _, _, err := PrepareSessionWorktree(ctx, repoDir, wtBase, "sess-wt-cp", "checkpoint-wt")
	if err != nil || mode != "worktree" {
		t.Fatalf("PrepareSessionWorktree failed: mode=%q err=%v", mode, err)
	}

	if err := os.WriteFile(filepath.Join(wtDir, "wt.txt"), []byte("before\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	treeSHA, _, ok, err := CreateGitCheckpoint(ctx, wtDir, "sess-wt-cp", "run-wt-1")
	if err != nil || !ok {
		t.Fatalf("CreateGitCheckpoint in worktree: ok=%v err=%v", ok, err)
	}
	if err := os.WriteFile(filepath.Join(wtDir, "wt.txt"), []byte("after\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	count, err := RestoreGitCheckpoint(ctx, wtDir, treeSHA)
	if err != nil || count != 1 {
		t.Fatalf("RestoreGitCheckpoint in worktree: count=%d err=%v", count, err)
	}
	got, err := os.ReadFile(filepath.Join(wtDir, "wt.txt"))
	if err != nil || string(got) != "before\n" {
		t.Fatalf("expected wt.txt restored to before, got %q err=%v", string(got), err)
	}
}

func TestCreateGitCheckpointCapturesSameSizeRacyEdit(t *testing.T) {
	ctx := context.Background()
	dir := initGitOpsTestRepo(t)
	appPath := filepath.Join(dir, "app.go")
	if err := os.WriteFile(appPath, []byte("v0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := RunGit(ctx, dir, "add", "app.go"); err != nil {
		t.Fatalf("git add: %v (%s)", err, out)
	}
	if out, err := RunGit(ctx, dir, "commit", "-m", "seed"); err != nil {
		t.Fatalf("git commit: %v (%s)", err, out)
	}
	idxInfo, err := os.Stat(filepath.Join(dir, ".git", "index"))
	if err != nil {
		t.Fatalf("stat .git/index: %v", err)
	}
	if err := os.WriteFile(appPath, []byte("v1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(appPath, idxInfo.ModTime(), idxInfo.ModTime()); err != nil {
		t.Fatalf("chtimes app.go: %v", err)
	}
	treeSHA, _, ok, err := CreateGitCheckpoint(ctx, dir, "sess-racy", "run-1")
	if err != nil || !ok {
		t.Fatalf("CreateGitCheckpoint: ok=%v err=%v", ok, err)
	}
	if err := os.WriteFile(appPath, []byte("v2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := RestoreGitCheckpoint(ctx, dir, treeSHA); err != nil {
		t.Fatalf("RestoreGitCheckpoint: %v", err)
	}
	got, err := os.ReadFile(appPath)
	if err != nil || string(got) != "v1\n" {
		t.Fatalf("expected app.go restored to v1, got %q err=%v", string(got), err)
	}
}
