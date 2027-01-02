package projects

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestCreateWorkspaceCheckpointNonGitShadowRepo(t *testing.T) {
	ctx := t.Context()
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	solirHome := filepath.Join(tmp, "solir")
	projectDir := filepath.Join(tmp, "workspace")
	if err := os.MkdirAll(filepath.Join(projectDir, "docs"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(projectDir, "scripts"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(projectDir, "node_modules", "pkg"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "AGENTS.md"), []byte("line1\nline2\n"), 0644); err != nil {
		t.Fatal(err)
	}
	spacedPath := filepath.Join(projectDir, "docs", "guide with space.md")
	if err := os.WriteFile(spacedPath, []byte("initial guide\n"), 0644); err != nil {
		t.Fatal(err)
	}
	quotedPath := filepath.Join(projectDir, "docs", `note"1.md`)
	if err := os.WriteFile(quotedPath, []byte("before quote\n"), 0644); err != nil {
		t.Fatal(err)
	}
	scriptPath := filepath.Join(projectDir, "scripts", "check.sh")
	if err := os.WriteFile(scriptPath, []byte("#!/bin/sh\nexit 0\n"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "node_modules", "pkg", "index.js"), []byte("ignored\n"), 0644); err != nil {
		t.Fatal(err)
	}
	subRepo := filepath.Join(projectDir, "subrepo")
	setupWorktreeTestRepo(t, subRepo)
	ignoredPath := filepath.Join(subRepo, "ignored.txt")
	if err := os.WriteFile(ignoredPath, []byte("nested before\n"), 0644); err != nil {
		t.Fatal(err)
	}

	beforeTree, _, ok, err := CreateWorkspaceCheckpoint(ctx, solirHome, projectDir, "sess-1", "run-1")
	if err != nil || !ok {
		t.Fatalf("before checkpoint failed: ok=%v err=%v", ok, err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "AGENTS.md"), []byte("line1\nupdated\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "docs", "modules.md"), []byte("new modules\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(quotedPath, []byte("after quote\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(scriptPath); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ignoredPath, []byte("nested after\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "node_modules", "pkg", "index.js"), []byte("changed\n"), 0644); err != nil {
		t.Fatal(err)
	}

	afterTree, _, ok, err := CreateWorkspaceCheckpoint(ctx, solirHome, projectDir, "sess-1", "run-1-after")
	if err != nil || !ok {
		t.Fatalf("after checkpoint failed: ok=%v err=%v", ok, err)
	}
	if _, err := os.Lstat(filepath.Join(projectDir, ".git")); !os.IsNotExist(err) {
		t.Fatal("must not create .git inside non-Git workspace")
	}

	repoDir := ResolveTurnSnapshotRepo(ctx, solirHome, projectDir)
	files, err := ReviewChanges(ctx, repoDir, "", ReviewOptions{Source: "turn", BeforeTree: beforeTree, AfterTree: afterTree})
	if err != nil {
		t.Fatalf("ReviewChanges failed: %v", err)
	}
	got := make([]string, 0, len(files))
	for _, f := range files {
		got = append(got, f.Path)
	}
	want := []string{"AGENTS.md", "docs/modules.md", `docs/note"1.md`, "scripts/check.sh"}
	if !slices.Equal(got, want) {
		t.Fatalf("changed paths = %v, want %v", got, want)
	}
	if !strings.Contains(files[0].Patch, "-line2") || !strings.Contains(files[0].Patch, "+updated") {
		t.Fatalf("unexpected AGENTS.md patch: %s", files[0].Patch)
	}

	_, beforeData, err := TurnFile(ctx, repoDir, beforeTree, "AGENTS.md")
	if err != nil || string(beforeData) != "line1\nline2\n" {
		t.Fatalf("before TurnFile mismatch: data=%q err=%v", string(beforeData), err)
	}
	_, afterData, err := TurnFile(ctx, repoDir, afterTree, "AGENTS.md")
	if err != nil || string(afterData) != "line1\nupdated\n" {
		t.Fatalf("after TurnFile mismatch: data=%q err=%v", string(afterData), err)
	}
	_, spacedData, err := TurnFile(ctx, repoDir, beforeTree, "docs/guide with space.md")
	if err != nil || string(spacedData) != "initial guide\n" {
		t.Fatalf("spaced TurnFile mismatch: data=%q err=%v", string(spacedData), err)
	}
}

func TestIsInsideGitWorkTreeDetectsNestedSubdir(t *testing.T) {
	ctx := t.Context()
	repo := t.TempDir()
	setupWorktreeTestRepo(t, repo)
	nested := filepath.Join(repo, "sub", "dir")
	if err := os.MkdirAll(nested, 0755); err != nil {
		t.Fatal(err)
	}
	if !IsInsideGitWorkTree(ctx, nested) {
		t.Fatal("expected nested directory inside Git repo to report true")
	}
	plain := t.TempDir()
	if IsInsideGitWorkTree(ctx, plain) {
		t.Fatal("expected plain non-Git directory to report false")
	}
}
