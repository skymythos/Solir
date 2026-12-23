package clef

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func TestScopedReviewDoesNotPublishDefaultDiff(t *testing.T) {
	g, home := newWave2BGateway(t, nil)
	repo := filepath.Join(home, "repo")
	initClefTestGitRepo(t, repo)
	dir := filepath.Join(home, "isolated")
	if _, err := projects.RunGit(t.Context(), repo, "worktree", "add", "-b", "topic", dir, "HEAD"); err != nil {
		t.Fatal(err)
	}
	g.stateMu.Lock()
	g.projectsMeta["project"] = &clefpb.Project{Id: "project", Dir: repo}
	g.sessionsMeta["main"] = &clefpb.Session{Id: "main", ProjectId: "project", WorktreeMode: "worktree", WorktreePath: dir}
	g.stateMu.Unlock()
	peer := PeerContext{Transport: "unix-socket"}
	writeSessionFile(t, g, "main", "app.go", "package app\nfunc New() {}\n")
	ch, unsubscribe := g.cfg.Bus.Subscribe()
	defer unsubscribe()
	in := &clefpb.ProjectDiffRequest{ProjectId: "project", SessionId: "main", Source: "unstaged"}
	msg, err := invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, in)
	if err != nil {
		t.Fatal(err)
	}
	data := msg.(*clefpb.ProjectDiffResponse)
	if len(data.GetFiles()) != 1 || data.GetSource() != "unstaged" {
		t.Fatalf("unexpected review: %s", data)
	}
	select {
	case event := <-ch:
		t.Fatalf("unexpected publication: %+v", event)
	default:
	}
	in.ContextPath = "app.go"
	if _, err = invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, in); err == nil {
		t.Fatal("file requires full context")
	}
	in.FullContext = true
	if _, err = invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, in); err != nil {
		t.Fatal(err)
	}
	in.ContextPath = ""
	in.FullContext = false
	in.Source = ""
	if _, err = invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, in); err != nil {
		t.Fatal(err)
	}
	waitBusDeltaForSession(t, ch, "main", clefpb.SyncDeltaOp_SYNC_DELTA_OP_DIFF_UPDATED, 5*time.Second)
	in.ProjectId = "other"
	in.Source = "staged"
	if _, err = invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, in); err == nil {
		t.Fatal("accepted another project")
	}
	blame := &clefpb.ReadFileRequest{ProjectId: "project", SessionId: "main", RelPath: "app.go", IncludeAttribution: true}
	res, err := invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE, blame)
	if err != nil {
		t.Fatal(err)
	}
	file := res.(*clefpb.ReadFileResponse)
	if file.GetContent() != "" || file.GetRevision() == "" || len(file.GetAttribution()) != 2 || file.GetAttribution()[0].GetSummary() != "initial commit" {
		t.Fatalf("unexpected attribution: %v", file)
	}
}

func TestHunkHandlerRequiresLocalWritableCopyAndFreshPatch(t *testing.T) {
	f := newReviewFixture(t)
	g, repo, dir := f.gateway, f.repo, f.thread.GetWorktreePath()
	f.write(t, "README.md", "new contents\n")

	files, err := projects.ReviewChanges(t.Context(), dir, "", projects.ReviewOptions{Source: "unstaged"})
	if err != nil || len(files) != 1 {
		t.Fatalf("read changes: %+v, %v", files, err)
	}
	req := &clefpb.GitChangeHunkRequest{ProjectId: f.thread.GetProjectId(), SessionId: f.thread.GetId(), ExpectedReview: f.revision(t), Action: "stage", Path: "README.md", Patch: files[0].Patch}
	const op = clefpb.ClefOp_CLEF_OP_GIT_CHANGE_HUNK
	peer := f.peer
	if _, err := invokePeerOp(t, g, PeerContext{Transport: "iroh-p2p"}, op, req); err == nil {
		t.Fatal("remote peer changed an isolated hunk")
	}
	req.SessionId = "base"
	if _, err := invokePeerOp(t, g, peer, op, req); err == nil {
		t.Fatal("main thread accepted a hunk")
	}
	req.SessionId = f.thread.GetId()
	if _, err := invokePeerOp(t, g, peer, op, req); err != nil {
		t.Fatalf("apply staged patch: %v", err)
	}
	if _, err := invokePeerOp(t, g, peer, op, req); err == nil {
		t.Fatal("stale hunk was applied again")
	}
	index, err := projects.RunGit(t.Context(), dir, "diff", "--cached", "--name-only")
	if err != nil || strings.TrimSpace(index) != "README.md" {
		t.Fatalf("index: %s, %v", index, err)
	}
	pristine, err := projects.RunGit(t.Context(), repo, "status", "--porcelain")
	if err != nil || pristine != "" {
		t.Fatalf("base changed: %s, %v", pristine, err)
	}
}
