package projects

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func initGitOpsTestRepo(t *testing.T) string {
	t.Helper()
	dir, _ := versionRepo(t)
	return dir
}

func TestGitStatusStageUnstageHunkPatchAndCommit(t *testing.T) {
	ctx := context.Background()
	nonGitDir := t.TempDir()
	nonGitStatus, err := GitStatus(ctx, nonGitDir)
	if err != nil {
		t.Fatalf("GitStatus non-git: %v", err)
	}
	if nonGitStatus.IsGitRepo {
		t.Fatalf("expected IsGitRepo=false for plain directory")
	}

	dir := initGitOpsTestRepo(t)
	initialContent := "line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\n"
	if err := os.WriteFile(filepath.Join(dir, "app.txt"), []byte(initialContent), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := GitStageUnstage(ctx, dir, []string{"app.txt"}, true, false, ""); err != nil {
		t.Fatalf("stage app.txt: %v", err)
	}
	commitRes, err := reviewed(t, dir, ResolveGitHead(ctx, dir)).Commit(ctx, dir, "seed lines", nil)
	if err != nil {
		t.Fatalf("GitCommit: %v", err)
	}
	if commitRes.CommitSHA == "" || commitRes.Summary == "" {
		t.Fatalf("expected commit sha and summary, got %+v", commitRes)
	}

	if _, err := reviewed(t, dir, ResolveGitHead(ctx, dir)).Commit(ctx, dir, "   ", nil); err == nil {
		t.Fatalf("expected error on empty commit message")
	}

	updatedContent := "line1-mod\nline2\nline3\nline4\nline5\nline6\nline7\nline8-mod\n"
	if err := os.WriteFile(filepath.Join(dir, "app.txt"), []byte(updatedContent), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "fresh.txt"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	st, err := GitStatus(ctx, dir)
	if err != nil {
		t.Fatalf("GitStatus: %v", err)
	}
	if !st.IsGitRepo || st.Branch != "main" || st.HeadSHA == "" || len(st.Files) != 2 {
		t.Fatalf("unexpected git status: %+v", st)
	}
	var foundApp, foundFresh bool
	for _, f := range st.Files {
		if f.Path == "app.txt" {
			foundApp = true
			if f.UnstagedCode != "M" || f.Additions != 2 || f.Deletions != 2 {
				t.Fatalf("unexpected app.txt status: %+v", f)
			}
		}
		if f.Path == "fresh.txt" {
			foundFresh = true
			if !f.Untracked || f.UnstagedCode != "?" {
				t.Fatalf("unexpected fresh.txt status: %+v", f)
			}
		}
	}
	if !foundApp || !foundFresh {
		t.Fatalf("expected app.txt and fresh.txt in status: %+v", st.Files)
	}

	firstHunkPatch := "diff --git a/app.txt b/app.txt\n--- a/app.txt\n+++ b/app.txt\n@@ -1,3 +1,3 @@\n-line1\n+line1-mod\n line2\n line3\n"
	if err := GitStageUnstage(ctx, dir, nil, true, false, firstHunkPatch); err != nil {
		t.Fatalf("stage hunk patch: %v", err)
	}
	stAfterHunk, err := GitStatus(ctx, dir)
	if err != nil {
		t.Fatalf("GitStatus after hunk stage: %v", err)
	}
	for _, f := range stAfterHunk.Files {
		if f.Path == "app.txt" && (f.StagedCode != "M" || f.UnstagedCode != "M") {
			t.Fatalf("expected partial staged+unstaged app.txt, got %+v", f)
		}
	}

	if err := GitStageUnstage(ctx, dir, nil, false, false, firstHunkPatch); err != nil {
		t.Fatalf("unstage hunk patch: %v", err)
	}
	stAfterUnstage, err := GitStatus(ctx, dir)
	if err != nil {
		t.Fatalf("GitStatus after hunk unstage: %v", err)
	}
	for _, f := range stAfterUnstage.Files {
		if f.Path == "app.txt" && f.StagedCode != "" {
			t.Fatalf("expected empty StagedCode after reverse hunk unstage, got %+v", f)
		}
	}

	if err := GitStageUnstage(ctx, dir, nil, true, true, ""); err != nil {
		t.Fatalf("stage all: %v", err)
	}
	updatedCommit, err := reviewed(t, dir, ResolveGitHead(ctx, dir)).Commit(ctx, dir, "updated seed", nil)
	if err != nil {
		t.Fatalf("review commit: %v", err)
	}
	if updatedCommit.CommitSHA == commitRes.CommitSHA {
		t.Fatalf("expected new SHA after commit, still %s", updatedCommit.CommitSHA)
	}
}

func TestGitDiscardPathValidationAndUntracked(t *testing.T) {
	ctx := context.Background()
	dir := initGitOpsTestRepo(t)

	if err := GitDiscard(ctx, dir, []string{"../escape.txt"}, false); err == nil {
		t.Fatalf("expected path traversal rejection")
	}
	if err := GitDiscard(ctx, dir, []string{"-rf"}, false); err == nil {
		t.Fatalf("expected dash-prefixed path rejection")
	}

	if err := os.WriteFile(filepath.Join(dir, "app.txt"), []byte("dirty\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "temp.txt"), []byte("untracked\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	if err := GitDiscard(ctx, dir, []string{"app.txt", "temp.txt"}, false); err != nil {
		t.Fatalf("GitDiscard tracked only: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "app.txt"))
	if err != nil || string(raw) != "v1\n" {
		t.Fatalf("expected app.txt restored to v1, got %q (err=%v)", string(raw), err)
	}
	if _, err := os.Stat(filepath.Join(dir, "temp.txt")); err != nil {
		t.Fatalf("expected untracked temp.txt kept when includeUntracked=false: %v", err)
	}

	if err := GitDiscard(ctx, dir, []string{"temp.txt"}, true); err != nil {
		t.Fatalf("GitDiscard untracked: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "temp.txt")); !os.IsNotExist(err) {
		t.Fatalf("expected untracked temp.txt removed, got err=%v", err)
	}
}

func TestGitBranchesUnmergedProtectionAndForceDelete(t *testing.T) {
	ctx := context.Background()
	dir := initGitOpsTestRepo(t)

	created, err := GitBranches(ctx, dir, "create", "feat/unmerged", "", false)
	if err != nil {
		t.Fatalf("create branch: %v", err)
	}
	if created.CurrentBranch != "feat/unmerged" {
		t.Fatalf("expected current branch feat/unmerged, got %q", created.CurrentBranch)
	}
	if err := os.WriteFile(filepath.Join(dir, "feature.txt"), []byte("wip\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := GitStageUnstage(ctx, dir, []string{"feature.txt"}, true, false, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := reviewed(t, dir, ResolveGitHead(ctx, dir)).Commit(ctx, dir, "unmerged feature work", nil); err != nil {
		t.Fatal(err)
	}

	if _, err := GitBranches(ctx, dir, "checkout", "main", "", false); err != nil {
		t.Fatalf("checkout main: %v", err)
	}

	listed, err := GitBranches(ctx, dir, "list", "", "", false)
	if err != nil {
		t.Fatalf("list branches: %v", err)
	}
	var sawFeature bool
	for _, b := range listed.Branches {
		if b.Name == "feat/unmerged" {
			sawFeature = true
			if b.Merged || b.UnmergedCommits != 1 {
				t.Fatalf("expected UnmergedCommits=1 and Merged=false, got %+v", b)
			}
		}
	}
	if !sawFeature {
		t.Fatalf("expected feat/unmerged in branch list: %+v", listed.Branches)
	}

	refused, err := GitBranches(ctx, dir, "delete", "feat/unmerged", "", false)
	if err != nil {
		t.Fatalf("guarded delete returned unexpected err: %v", err)
	}
	if !refused.RefusedUnmergedWork {
		t.Fatalf("expected RefusedUnmergedWork=true for unmerged branch, got %+v", refused)
	}
	stillExists := false
	for _, b := range refused.Branches {
		if b.Name == "feat/unmerged" {
			stillExists = true
		}
	}
	if !stillExists {
		t.Fatalf("expected unmerged branch to remain intact after refusal")
	}

	forced, err := GitBranches(ctx, dir, "delete", "feat/unmerged", "", true)
	if err != nil {
		t.Fatalf("force delete: %v", err)
	}
	if forced.RefusedUnmergedWork {
		t.Fatalf("expected RefusedUnmergedWork=false on force delete")
	}
	for _, b := range forced.Branches {
		if b.Name == "feat/unmerged" {
			t.Fatalf("expected feat/unmerged deleted after force=true")
		}
	}

	if _, err := GitBranches(ctx, dir, "create", "feat/merged", "", false); err != nil {
		t.Fatal(err)
	}
	if _, err := GitBranches(ctx, dir, "checkout", "main", "", false); err != nil {
		t.Fatal(err)
	}
	mergedDel, err := GitBranches(ctx, dir, "delete", "feat/merged", "", false)
	if err != nil {
		t.Fatalf("delete merged branch: %v", err)
	}
	if mergedDel.RefusedUnmergedWork {
		t.Fatalf("expected merged branch delete to succeed without refusal")
	}
}

func TestGitStashAndLogAndSyncOperations(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	remoteDir := filepath.Join(tmp, "remote.git")
	if err := os.MkdirAll(remoteDir, 0o755); err != nil {
		t.Fatal(err)
	}
	runWorktreeTestGit(t, remoteDir, "init", "--bare")

	dir := filepath.Join(tmp, "repo")
	setupWorktreeTestRepo(t, dir)
	runWorktreeTestGit(t, dir, "remote", "add", "origin", remoteDir)
	runWorktreeTestGit(t, dir, "push", "-u", "origin", "main")

	if err := os.WriteFile(filepath.Join(dir, "app.txt"), []byte("stashed change\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	pushed, err := GitStash(ctx, dir, "push", "wip save", "")
	if err != nil {
		t.Fatalf("stash push: %v", err)
	}
	if len(pushed.Entries) != 1 || !strings.Contains(pushed.Entries[0].Message, "wip save") {
		t.Fatalf("unexpected stash entries: %+v", pushed.Entries)
	}

	st, err := GitStatus(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if st.StashCount != 1 {
		t.Fatalf("expected StashCount=1, got %d", st.StashCount)
	}

	popped, err := GitStash(ctx, dir, "pop", "", "stash@{0}")
	if err != nil {
		t.Fatalf("stash pop: %v", err)
	}
	if len(popped.Entries) != 0 {
		t.Fatalf("expected 0 stashes after pop, got %+v", popped.Entries)
	}

	if _, err := GitStash(ctx, dir, "drop", "", "--bad"); err == nil {
		t.Fatalf("expected invalid stash ref error")
	}

	if _, err := GitStash(ctx, dir, "push", "to-drop", ""); err != nil {
		t.Fatal(err)
	}
	dropped, err := GitStash(ctx, dir, "drop", "", "stash@{0}")
	if err != nil {
		t.Fatalf("stash drop: %v", err)
	}
	if len(dropped.Entries) != 0 {
		t.Fatalf("expected 0 stashes after drop, got %+v", dropped.Entries)
	}

	logRes, err := GitLogAndSync(ctx, dir, "log", 10)
	if err != nil {
		t.Fatalf("git log: %v", err)
	}
	if len(logRes.Commits) != 1 || logRes.Commits[0].Subject != "initial" {
		t.Fatalf("unexpected commit log: %+v", logRes.Commits)
	}

	if _, err := GitLogAndSync(ctx, dir, "fetch", 0); err != nil {
		t.Fatalf("git fetch: %v", err)
	}
	if _, err := GitLogAndSync(ctx, dir, "pull", 0); err != nil {
		t.Fatalf("git pull: %v", err)
	}
	if _, err := GitLogAndSync(ctx, dir, "push", 0); err != nil {
		t.Fatalf("git push: %v", err)
	}
	if _, err := GitLogAndSync(ctx, dir, "repack", 0); err != nil {
		t.Fatalf("git repack: %v", err)
	}
}
