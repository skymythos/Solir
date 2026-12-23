package clef

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

type reviewFixture struct {
	gateway *Gateway
	client  net.Conn
	peer    PeerContext
	repo    string
	thread  *clefpb.Session
}

func newReviewFixture(t *testing.T) reviewFixture {
	t.Helper()
	gw, home := newWave2BGateway(t, nil)
	repo := filepath.Join(home, "review-source")
	initGatewayGitRepo(t, repo)
	peer := PeerContext{Principal: auth.Principal{Kind: "local", Name: "Desktop Host"}, Transport: "unix-socket"}
	server, cli := net.Pipe()
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		defer close(done)
		if err := gw.ServeStream(ctx, server, peer); err != nil && ctx.Err() == nil {
			t.Error(err)
		}
	}()
	t.Cleanup(func() {
		cancel()
		if err := cli.Close(); err != nil {
			t.Error(err)
		}
		if err := server.Close(); err != nil {
			t.Error(err)
		}
		<-done
	})
	var project clefpb.Project
	callGatewayTestRPC(t, cli, "p1", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Name: "Workbench", Dir: repo, CoordinatorTool: "codex"}, &project)
	thread := prepareTestThread(t, gw, cli, project.GetId(), "codex")
	return reviewFixture{gw, cli, peer, repo, thread}
}

func (f reviewFixture) write(t *testing.T, path, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(f.thread.GetWorktreePath(), path), []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
}

func (f reviewFixture) revision(t *testing.T) string {
	t.Helper()
	var review clefpb.ProjectDiffResponse
	callGatewayTestRPC(t, f.client, "diff", clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, &clefpb.ProjectDiffRequest{ProjectId: f.thread.GetProjectId(), SessionId: f.thread.GetId(), Source: "session"}, &review)
	if len(review.GetReviewRevision()) != 64 || review.GetReviewStatus().GetBranch() != f.thread.GetBranch() {
		t.Fatalf("missing verified review: %v", &review)
	}
	return review.GetReviewRevision()
}

func TestReviewVersionBlocksStaleAndImplicitChanges(t *testing.T) {
	f := newReviewFixture(t)
	f.write(t, "README.md", "first\n")
	pid, sid := f.thread.GetProjectId(), f.thread.GetId()
	req := &clefpb.GitStageUnstageRequest{ProjectId: pid, SessionId: sid, Stage: true, Paths: []string{"README.md"}}
	const stage = clefpb.ClefOp_CLEF_OP_GIT_STAGE_UNSTAGE
	deny := func(reason string) {
		t.Helper()
		res := callPipeRPC(t, f.client, "stage", stage, req)
		if res.GetOk() || res.GetError().GetReason() != reason {
			t.Fatalf("expected %s, got %v", reason, res)
		}
	}
	deny("WORKSPACE_PROTECTED")
	req.ExpectedReview = f.revision(t)
	f.write(t, "README.md", "other\n")
	deny("REVIEW_CHANGED")
	req.ExpectedReview = f.revision(t)
	req.All = true
	deny("WORKSPACE_PROTECTED")
	req.All = false
	req.Patch = "patch"
	deny("WORKSPACE_PROTECTED")
	req.Patch = ""
	req.Paths = []string{".", "README.md"}
	deny("WORKSPACE_PROTECTED")
	req.Paths = []string{"README.md"}
	req.SessionId = ""
	deny("WORKSPACE_PROTECTED")
	req.SessionId = sid
	req.ProjectId = "other"
	deny("WORKSPACE_PROTECTED")
	req.ProjectId = pid
	var status clefpb.GitStatusResponse
	callGatewayTestRPC(t, f.client, "stage", stage, req, &status)
	if len(status.GetFiles()) != 1 || status.GetFiles()[0].GetStagedCode() != "M" {
		t.Fatalf("not staged: %v", &status)
	}
	deny("REVIEW_CHANGED")
	req.Stage = false
	req.ExpectedReview = f.revision(t)
	callGatewayTestRPC(t, f.client, "unstage", stage, req, &status)
	if len(status.GetFiles()) != 1 || status.GetFiles()[0].GetStagedCode() != "" {
		t.Fatalf("not unstaged: %v", &status)
	}
}

func TestReviewCommitAndDiscardOnlyExplicitChanges(t *testing.T) {
	f := newReviewFixture(t)
	f.write(t, "README.md", "reviewed\n")
	f.write(t, "draft", "draft\n")
	pid, sid := f.thread.GetProjectId(), f.thread.GetId()
	const commit = clefpb.ClefOp_CLEF_OP_GIT_COMMIT
	req := &clefpb.GitCommitRequest{ProjectId: pid, SessionId: sid, ExpectedReview: f.revision(t), Message: "docs: update readme", IncludePaths: []string{"README.md"}, Amend: true}
	if callPipeRPC(t, f.client, "amend", commit, req).GetOk() {
		t.Fatal("unexpected amend")
	}
	req.Amend = false
	var result clefpb.GitCommitResponse
	callGatewayTestRPC(t, f.client, "commit", commit, req, &result)
	dir := f.thread.GetWorktreePath()
	if result.GetCommitSha() == "" || result.GetCommitSha() != projects.ResolveGitHead(t.Context(), dir) {
		t.Fatalf("wrong commit: %v", &result)
	}
	if out, err := projects.RunGit(t.Context(), dir, "show", "HEAD:README.md"); err != nil || out != "reviewed\n" {
		t.Fatalf("missing contents %q %v", out, err)
	}
	if _, err := projects.RunGit(t.Context(), dir, "show", "HEAD:draft"); err == nil {
		t.Fatal("committed an unselected file")
	}
	if callPipeRPC(t, f.client, "repeat", commit, req).GetOk() {
		t.Fatal("stale commit accepted")
	}
	const discard = clefpb.ClefOp_CLEF_OP_GIT_DISCARD
	undo := &clefpb.GitDiscardRequest{ProjectId: pid, SessionId: sid, ExpectedReview: f.revision(t)}
	if callPipeRPC(t, f.client, "all", discard, undo).GetOk() {
		t.Fatal("implicit discard")
	}
	undo.Paths = []string{"draft"}
	if callPipeRPC(t, f.client, "untracked", discard, undo).GetOk() {
		t.Fatal("implicit untracked deletion")
	}
	undo.IncludeUntracked = true
	var status clefpb.GitStatusResponse
	callGatewayTestRPC(t, f.client, "discard", discard, undo, &status)
	if len(status.GetFiles()) != 0 {
		t.Fatal("untracked file not removed")
	}
	if out, err := projects.RunGit(t.Context(), f.repo, "status", "--porcelain"); err != nil || out != "" || projects.ResolveGitHead(t.Context(), f.repo) != f.thread.GetOriginHead() {
		t.Fatalf("main changed %q %v", out, err)
	}
}

func TestReviewRequiresVerifiedLocalWorkspace(t *testing.T) {
	f := newReviewFixture(t)
	f.write(t, "README.md", "edited\n")
	g := f.gateway
	sid := f.thread.GetId()
	req := &clefpb.GitStageUnstageRequest{ProjectId: f.thread.GetProjectId(), SessionId: sid, ExpectedReview: f.revision(t), Paths: []string{"README.md"}, Stage: true}
	const op = clefpb.ClefOp_CLEF_OP_GIT_STAGE_UNSTAGE
	for _, peer := range []PeerContext{{Transport: "unix-socket"}, {Transport: "iroh-p2p", Principal: f.peer.Principal}, {Transport: "named-pipe", Principal: auth.Principal{Kind: "device"}}} {
		if threadOperationEnabled(peer, op) {
			t.Fatal("enabled nonlocal peer")
		}
		if _, err := invokePeerOp(t, g, peer, op, req); err == nil {
			t.Fatal("mutation accepted for nonlocal peer")
		}
	}
	cases := []func(*clefpb.Session){
		func(s *clefpb.Session) { s.Archived = true },
		func(s *clefpb.Session) { s.BaselineRevision = "" },
		func(s *clefpb.Session) { s.WorktreePath = f.repo },
		func(s *clefpb.Session) { s.BaseCommit = "bad" },
		func(s *clefpb.Session) { s.ExecutionEnv = clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH },
		func(s *clefpb.Session) { s.ExecutionEnv = clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE },
	}
	for i, mutate := range cases {
		session := proto.CloneOf(f.thread)
		mutate(session)
		g.stateMu.Lock()
		g.sessionsMeta[sid] = session
		g.stateMu.Unlock()
		if callPipeRPC(t, f.client, "denied", op, req).GetOk() {
			t.Fatalf("accepted invalid workspace %d", i)
		}
	}
	if out, err := projects.RunGit(t.Context(), f.thread.GetWorktreePath(), "diff", "--cached"); err != nil || out != "" {
		t.Fatalf("index changed %q %v", out, err)
	}
}

func TestReviewRequiresAnUpdatedSnapshotOnPrivateBranchSwitch(t *testing.T) {
	f := newReviewFixture(t)
	pid, sid := f.thread.GetProjectId(), f.thread.GetId()
	const stage = clefpb.ClefOp_CLEF_OP_GIT_STAGE_UNSTAGE
	f.write(t, "README.md", "private\n")
	request := &clefpb.GitStageUnstageRequest{ProjectId: pid, SessionId: sid, Paths: []string{"README.md"}, Stage: true, ExpectedReview: f.revision(t)}
	var branch clefpb.GitBranchesResponse
	callGatewayTestRPC(t, f.client, "branch", clefpb.ClefOp_CLEF_OP_GIT_BRANCHES, &clefpb.GitBranchesRequest{ProjectId: pid, SessionId: sid, Action: "create", BranchName: "topic/new"}, &branch)
	if res := callPipeRPC(t, f.client, "old-branch", stage, request); res.GetOk() || res.GetError().GetReason() != "REVIEW_CHANGED" {
		t.Fatalf("wrong response: %v", res)
	}
	var review clefpb.ProjectDiffResponse
	callGatewayTestRPC(t, f.client, "new-review", clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, &clefpb.ProjectDiffRequest{ProjectId: pid, SessionId: sid, Source: "unstaged"}, &review)
	if review.GetReviewStatus().GetBranch() != "topic/new" || review.GetReviewRevision() == request.GetExpectedReview() {
		t.Fatal("expected private branch and a fresh version")
	}
	request.ExpectedReview = review.GetReviewRevision()
	var status clefpb.GitStatusResponse
	callGatewayTestRPC(t, f.client, "stage", stage, request, &status)
	if out, err := projects.RunGit(t.Context(), f.repo, "branch", "--list", "topic/new"); err != nil || out != "" {
		t.Fatalf("branch on main project: %q %v", out, err)
	}
}
