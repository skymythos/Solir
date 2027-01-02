package projects

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/projects/internal/sparse"
)

func createSparseMultiRepoFixture(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	writeSparseTestFile(t, dir, "README.md", "root readme\n")
	writeSparseTestFile(t, dir, "docs/arch.md", "architecture notes\n")
	writeSparseTestFile(t, dir, ".env.local", "SECRET=topsecret\n")
	writeSparseTestFile(t, dir, ".DS_Store", "finder\n")
	writeSparseTestFile(t, dir, "node_modules/pkg/index.js", "module.exports = {}\n")
	writeSparseTestFile(t, dir, "third-ecosystem/demo/guide.md", "demo guide\n")

	largePath := filepath.Join(dir, "large.bin")
	largeFile, err := os.Create(largePath)
	if err != nil {
		t.Fatal(err)
	}
	if err := largeFile.Truncate(sparse.MaxSingleFileBytes + 16); err != nil {
		t.Fatal(err)
	}
	if err := largeFile.Close(); err != nil {
		t.Fatal(err)
	}

	if err := os.Symlink(filepath.Join(dir, "README.md"), filepath.Join(dir, "link.md")); err != nil {
		t.Fatal(err)
	}

	childRepo := filepath.Join(dir, "pole-sidecar")
	setupWorktreeTestRepo(t, childRepo)
	writeSparseTestFile(t, childRepo, "README.md", "sidecar repo readme\n")

	nestedRepo := filepath.Join(dir, "third-ecosystem", "dubbo")
	setupWorktreeTestRepo(t, nestedRepo)
	writeSparseTestFile(t, nestedRepo, "pom.xml", "<project/>\n")
	return dir
}

func writeSparseTestFile(t *testing.T, root, rel, content string) {
	t.Helper()
	target := filepath.Join(root, rel)
	if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte(content), 0644); err != nil {
		t.Fatal(err)
	}
}

func TestSparseBaselineExcludesNestedReposAndCaches(t *testing.T) {
	dir := createSparseMultiRepoFixture(t)
	base, err := InspectBaseline(t.Context(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if !base.Sparse || base.Status.IsGitRepo {
		t.Fatalf("expected sparse non-Git baseline, got %+v", base)
	}
	want := []string{"README.md", "docs/arch.md", "third-ecosystem/demo/guide.md"}
	if !slices.Equal(base.tracked, want) {
		t.Fatalf("tracked mismatch: got %v, want %v", base.tracked, want)
	}
	if repos := DetectChildGitRepos(dir, 10); !slices.Equal(repos, []string{"pole-sidecar"}) {
		t.Fatalf("unexpected child git repos: %v", repos)
	}

	dest := t.TempDir()
	sha, err := base.Materialize(t.Context(), dir, dest, "head", "feature/sparse-1", nil)
	if err != nil {
		t.Fatal(err)
	}
	if sha == "" {
		t.Fatal("missing sparse baseline commit")
	}
	if _, err := os.Lstat(filepath.Join(dir, ".git")); !os.IsNotExist(err) {
		t.Fatal("must not create .git in user directory")
	}
	for _, excluded := range []string{
		".env.local",
		".DS_Store",
		"node_modules/pkg/index.js",
		"large.bin",
		"link.md",
		"pole-sidecar/README.md",
		"third-ecosystem/dubbo/pom.xml",
	} {
		if _, err := os.Lstat(filepath.Join(dest, excluded)); !os.IsNotExist(err) {
			t.Fatalf("excluded path staged: %s", excluded)
		}
	}
	info, isSparse, err := ReadSparseBaseline(dest)
	if err != nil || !isSparse || info.Commit != sha || info.Revision != base.Revision {
		t.Fatalf("invalid sparse baseline record: sparse=%v err=%v info=%+v", isSparse, err, info)
	}
}

func TestSparseBaselineStillRejectsNestedGitSubdirAndUnbornRepo(t *testing.T) {
	dir := createSparseMultiRepoFixture(t)
	subdir := filepath.Join(dir, "pole-sidecar")
	nestedSub := filepath.Join(subdir, "nested")
	if err := os.MkdirAll(nestedSub, 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := InspectBaseline(t.Context(), nestedSub); err == nil {
		t.Fatal("accepted subdirectory inside Git repo")
	}

	unborn, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	runWorktreeTestGit(t, unborn, "init", "-b", "main")
	if _, err := InspectBaseline(t.Context(), unborn); err == nil {
		t.Fatal("accepted unborn Git repo")
	}
}

func TestApplySparsePatchesCASAndAdvanceBaseline(t *testing.T) {
	dir := createSparseMultiRepoFixture(t)
	base, err := InspectBaseline(t.Context(), dir)
	if err != nil {
		t.Fatal(err)
	}
	dest := t.TempDir()
	sha, err := base.Materialize(t.Context(), dir, dest, "head", "feature/sparse-cas", nil)
	if err != nil {
		t.Fatal(err)
	}
	writeSparseTestFile(t, dest, "AGENTS.md", "module guide v1\n")
	writeSparseTestFile(t, dest, "README.md", "root readme updated\n")
	if err := os.Remove(filepath.Join(dest, "docs/arch.md")); err != nil {
		t.Fatal(err)
	}
	patch, err := SnapshotThread(t.Context(), dest, sha)
	if err != nil {
		t.Fatal(err)
	}

	info, _, err := ReadSparseBaseline(dest)
	if err != nil {
		t.Fatal(err)
	}
	if err := ApplySparsePatchesCAS(t.Context(), dir, info.FileDigests, []ThreadPatch{patch}); err != nil {
		t.Fatal(err)
	}
	if string(baselineContent(t, dir, "AGENTS.md")) != "module guide v1\n" {
		t.Fatal("AGENTS.md not written")
	}
	if string(baselineContent(t, dir, "README.md")) != "root readme updated\n" {
		t.Fatal("README.md not updated")
	}
	if _, err := os.Lstat(filepath.Join(dir, "docs/arch.md")); !os.IsNotExist(err) {
		t.Fatal("docs/arch.md not deleted")
	}
	if _, err := os.Lstat(filepath.Join(dir, ".git")); !os.IsNotExist(err) {
		t.Fatal("unexpected .git created in project directory")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".solir-cas-") {
			t.Fatalf("leftover temp file: %s", entry.Name())
		}
	}

	newRev, newCommit, err := AdvanceSparseBaseline(t.Context(), dest, dir, patch.Paths)
	if err != nil {
		t.Fatal(err)
	}
	if newRev == base.Revision || newCommit == sha {
		t.Fatal("baseline did not advance")
	}
	writeSparseTestFile(t, dest, "AGENTS.md", "module guide v2\n")
	secondPatch, err := SnapshotThread(t.Context(), dest, newCommit)
	if err != nil {
		t.Fatal(err)
	}
	info2, _, err := ReadSparseBaseline(dest)
	if err != nil {
		t.Fatal(err)
	}
	if err := ApplySparsePatchesCAS(t.Context(), dir, info2.FileDigests, []ThreadPatch{secondPatch}); err != nil {
		t.Fatalf("second turn merge failed: %v", err)
	}
	if string(baselineContent(t, dir, "AGENTS.md")) != "module guide v2\n" {
		t.Fatal("AGENTS.md v2 not written")
	}
}

func TestApplySparsePatchesCASFailsClosedOnConflictsAndProtectedTargets(t *testing.T) {
	dir := createSparseMultiRepoFixture(t)
	base, err := InspectBaseline(t.Context(), dir)
	if err != nil {
		t.Fatal(err)
	}
	dest := t.TempDir()
	sha, err := base.Materialize(t.Context(), dir, dest, "head", "feature/sparse-conflict", nil)
	if err != nil {
		t.Fatal(err)
	}
	info, _, err := ReadSparseBaseline(dest)
	if err != nil {
		t.Fatal(err)
	}

	writeSparseTestFile(t, dest, "AGENTS.md", "new agents\n")
	addPatch, err := SnapshotThread(t.Context(), dest, sha)
	if err != nil {
		t.Fatal(err)
	}
	writeSparseTestFile(t, dir, "AGENTS.md", "user created\n")
	if err := ApplySparsePatchesCAS(t.Context(), dir, info.FileDigests, []ThreadPatch{addPatch}); err == nil {
		t.Fatal("overwrote concurrently created file")
	}
	if string(baselineContent(t, dir, "AGENTS.md")) != "user created\n" {
		t.Fatal("concurrent file modified on conflict")
	}
	if err := os.Remove(filepath.Join(dir, "AGENTS.md")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(dest, "AGENTS.md")); err != nil {
		t.Fatal(err)
	}

	writeSparseTestFile(t, dest, "README.md", "solir change\n")
	modPatch, err := SnapshotThread(t.Context(), dest, sha)
	if err != nil {
		t.Fatal(err)
	}
	writeSparseTestFile(t, dir, "README.md", "user edit\n")
	if err := ApplySparsePatchesCAS(t.Context(), dir, info.FileDigests, []ThreadPatch{modPatch}); err == nil {
		t.Fatal("overwrote concurrently modified file")
	}
	if string(baselineContent(t, dir, "README.md")) != "user edit\n" {
		t.Fatal("concurrent edit clobbered")
	}

	nestedPatch := ThreadPatch{
		Paths: []string{"pole-sidecar/injected.txt"},
		Diff:  "diff --git a/pole-sidecar/injected.txt b/pole-sidecar/injected.txt\nnew file mode 100644\nindex 0000000..ce01362\n--- /dev/null\n+++ b/pole-sidecar/injected.txt\n@@ -0,0 +1 @@\n+hello\n",
	}
	if err := ApplySparsePatchesCAS(t.Context(), dir, info.FileDigests, []ThreadPatch{nestedPatch}); err == nil {
		t.Fatal("allowed write inside nested Git repository")
	}

	largePatch := ThreadPatch{
		Paths: []string{"large.bin"},
		Diff:  "diff --git a/large.bin b/large.bin\nnew file mode 100644\nindex 0000000..ce01362\n--- /dev/null\n+++ b/large.bin\n@@ -0,0 +1 @@\n+hello\n",
	}
	if err := ApplySparsePatchesCAS(t.Context(), dir, info.FileDigests, []ThreadPatch{largePatch}); err == nil {
		t.Fatal("allowed overwrite of skipped large file")
	}
}
