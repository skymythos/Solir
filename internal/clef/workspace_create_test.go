package clef

import (
	"os"
	"path/filepath"
	"testing"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func requireProjectSnapshot(t *testing.T, g *Gateway, id string) *clefpb.Project {
	t.Helper()
	project := g.projectSnapshot(id)
	if project == nil || project.Id != id || project.Dir == "" {
		t.Fatalf("missing or invalid project snapshot for %q", id)
	}
	return project
}

func createWorkspaceForTest(t *testing.T, f reviewFixture, key string, req *clefpb.CreateSessionRequest) *clefpb.Session {
	t.Helper()
	res := callKeyedRPC(t, f.client, key, key, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, req)
	if !res.GetOk() {
		t.Fatalf("workspace creation failed: %v", res.GetError())
	}
	var sess clefpb.Session
	if err := proto.Unmarshal(res.GetPayload(), &sess); err != nil {
		t.Fatal(err)
	}
	return &sess
}

func TestNamedWorkspaceCreateFromHead(t *testing.T) {
	f := newReviewFixture(t)
	project := requireProjectSnapshot(t, f.gateway, f.thread.ProjectId)
	if err := os.WriteFile(filepath.Join(f.repo, "README.md"), []byte("uncommitted"), 0600); err != nil {
		t.Fatal(err)
	}
	req := &clefpb.CreateSessionRequest{ProjectId: project.Id, UseWorktree: true, WorkspaceBranch: "docs/quickstart", ToolId: "codex"}
	sess := createWorkspaceForTest(t, f, "new-workspace", req)
	if sess.WorkspaceId != sess.Id || sess.ParentSessionId != "" || sess.WorktreeMode != "worktree" || sess.Branch != req.WorkspaceBranch {
		t.Fatalf("unexpected workspace identity: %v", sess)
	}
	if sess.BaselineMode != "head" || sess.OriginHead != projects.ResolveGitHead(t.Context(), f.repo) || sess.LatestRun != nil {
		t.Fatalf("expected an idle HEAD workspace: %v", sess)
	}
	dir, err := f.gateway.resolveWritableSessionDir(project.Id, sess.Id)
	if err != nil || dir == f.repo {
		t.Fatalf("private workspace missing: %q %v", dir, err)
	}
	if branch, err := projects.RunGit(t.Context(), dir, "branch", "--show-current"); err != nil || branch != req.WorkspaceBranch+"\n" {
		t.Fatalf("wrong isolated branch %q: %v", branch, err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "README.md"))
	if err != nil || string(data) != "hello\n" {
		t.Fatalf("unexpected baseline %q: %v", data, err)
	}
	if branches, err := projects.RunGit(t.Context(), f.repo, "branch", "--list", req.WorkspaceBranch); err != nil || branches != "" {
		t.Fatalf("modified original refs %q: %v", branches, err)
	}
	again := createWorkspaceForTest(t, f, "new-workspace", req)
	if again.Id != sess.Id {
		t.Fatal("duplicate request created a second workspace")
	}
	if r := callKeyedRPC(t, f.client, "duplicate", "another-key", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, req); r.GetOk() {
		t.Fatal("duplicate branch name accepted")
	}
	req.WorkspaceBranch = "docs"
	if _, err := invokePeerOp(t, f.gateway, f.peer, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, req); err == nil {
		t.Fatal("accepted branch prefix collision with active workspace")
	}
	req.WorkspaceBranch = "other"
	if r := callKeyedRPC(t, f.client, "reused", "new-workspace", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, req); r.GetOk() {
		t.Fatal("reused receipt changed destination")
	}
	if err := f.gateway.validateWorkspaceLocation(sess); err != nil {
		t.Fatal(err)
	}
}

func TestNamedWorkspaceArchivePreservesFilesAndIdentity(t *testing.T) {
	f := newReviewFixture(t)
	req := &clefpb.CreateSessionRequest{ProjectId: f.thread.ProjectId, UseWorktree: true, WorkspaceBranch: "docs/history"}
	first := createWorkspaceForTest(t, f, "first", req)
	filename := filepath.Join(first.WorktreePath, "unsaved.txt")
	if err := os.WriteFile(filename, []byte("work in progress"), 0600); err != nil {
		t.Fatal(err)
	}
	archive := &clefpb.SetSessionArchivedRequest{SessionId: first.Id, Archived: true}
	if _, err := invokePeerOp(t, f.gateway, f.peer, clefpb.ClefOp_CLEF_OP_SESSION_SET_ARCHIVED, archive); err != nil {
		t.Fatal(err)
	}
	next := createWorkspaceForTest(t, f, "next", req)
	if next.WorktreePath == first.WorktreePath {
		t.Fatal("reused archived directory")
	}
	archive.Archived = false
	if _, err := invokePeerOp(t, f.gateway, f.peer, clefpb.ClefOp_CLEF_OP_SESSION_SET_ARCHIVED, archive); err == nil {
		t.Fatal("restored two active workspaces with identical names")
	}
	if b, err := os.ReadFile(filename); err != nil || string(b) != "work in progress" {
		t.Fatalf("archived files changed: %s %v", b, err)
	}
}

func TestNamedWorkspaceChatTarget(t *testing.T) {
	f := newReviewFixture(t)
	project := requireProjectSnapshot(t, f.gateway, f.thread.ProjectId)
	root := createWorkspaceForTest(t, f, "root", &clefpb.CreateSessionRequest{ProjectId: project.Id, UseWorktree: true, WorkspaceBranch: "docs/help"})
	for _, target := range []struct{ id, dir string }{
		{project.MainSessionId, project.Dir},
		{root.Id, root.WorktreePath},
	} {
		req := &clefpb.CreateSessionRequest{ProjectId: project.Id, WorkspaceId: target.id, ToolId: "claude"}
		chat := createWorkspaceForTest(t, f, "chat-"+target.id, req)
		if chat.WorkspaceId != target.id || chat.WorktreeMode != "linked" || chat.ParentSessionId != "" || chat.WorktreePath != "" || chat.Branch != "" {
			t.Fatalf("unexpected linked session: %v", chat)
		}
		_, dir, err := f.gateway.resolveWorkspaceActionDir(project.Id, chat.Id)
		if err != nil || dir != target.dir {
			t.Fatalf("wrong destination %q: %v", dir, err)
		}
		if _, err := invokePeerOp(t, f.gateway, f.peer, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{ProjectId: project.Id, WorkspaceId: chat.Id}); err == nil {
			t.Fatal("a linked chat cannot become a root")
		}
		req.ParentSessionId = chat.Id
		if _, err := invokePeerOp(t, f.gateway, f.peer, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, req); err == nil {
			t.Fatal("external create cannot assign a parent")
		}
		child, err := f.gateway.createSessionInternal(t.Context(), req)
		if err != nil || child.GetParentSessionId() != chat.Id || child.GetWorkspaceId() != target.id || child.GetWorktreePath() != "" {
			t.Fatalf("delegated session failed to inherit its workspace: %v %v", child, err)
		}
		if work, err := f.gateway.linkedWorkspace(child); err != nil || work != target.dir {
			t.Fatalf("delegated directory mismatch %q: %v", work, err)
		}
	}
	if _, err := f.gateway.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: project.Id, WorkspaceId: root.Id, ParentSessionId: project.MainSessionId}); err == nil {
		t.Fatal("accepted delegation across workspaces")
	}
	if err := os.Rename(root.WorktreePath, root.WorktreePath+"-moved"); err != nil {
		t.Fatal(err)
	}
	req := &clefpb.CreateSessionRequest{ProjectId: project.Id, WorkspaceId: root.Id}
	if _, err := invokePeerOp(t, f.gateway, f.peer, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, req); err == nil {
		t.Fatal("missing workspace fell back to the original directory")
	}
}

func TestNamedWorkspaceRejectsInvalidTargets(t *testing.T) {
	f := newReviewFixture(t)
	pid := f.thread.ProjectId
	main := f.gateway.projectMainSessionID(pid)
	otherDir := filepath.Join(filepath.Dir(f.repo), "another")
	initGatewayGitRepo(t, otherDir)
	other, err := invokeDirectOp(t, f.gateway, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Dir: otherDir})
	if err != nil {
		t.Fatal(err)
	}
	req := &clefpb.CreateSessionRequest{ProjectId: pid, UseWorktree: true, WorkspaceBranch: "docs/new"}
	if _, err := invokePeerOp(t, f.gateway, PeerContext{Transport: "iroh-p2p"}, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, req); err == nil {
		t.Fatal("paired client created a local workspace")
	}
	for _, invalid := range []*clefpb.CreateSessionRequest{
		{ProjectId: pid, WorkspaceId: other.(*clefpb.Project).MainSessionId},
		{ProjectId: pid, WorkspaceId: f.thread.Id},
		{ProjectId: pid, WorkspaceId: main, UseWorktree: true, WorkspaceBranch: "conflict"},
		{ProjectId: pid, WorkspaceId: main, ParentSessionId: main},
		{ProjectId: pid, WorkspaceId: main, ExecutionEnv: clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE},
		{ProjectId: pid, WorkspaceId: main, SshHostId: "other"},
		{ProjectId: pid, WorkspaceBranch: "missing-checkbox"},
		{ProjectId: pid, UseWorktree: true},
		{UseWorktree: true, WorkspaceBranch: "no-project"},
	} {
		if _, err := invokePeerOp(t, f.gateway, f.peer, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, invalid); err == nil {
			t.Fatalf("accepted invalid request: %v", invalid)
		}
	}
	for _, branch := range []string{"main", "main/docs", "HEAD", "../escape", "bad name", "-options", "docs/.private", "foo.lock", "@{-1}"} {
		req.WorkspaceBranch = branch
		if _, err := invokePeerOp(t, f.gateway, f.peer, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, req); err == nil {
			t.Fatalf("accepted invalid branch: %q", branch)
		}
	}
}
