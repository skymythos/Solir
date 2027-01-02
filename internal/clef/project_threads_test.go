package clef

import (
	"context"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func openTestProjectGateway(t *testing.T, solirHome, userHome string) *Gateway {
	t.Helper()
	trust, err := auth.OpenTrustAuthority(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	sessStore, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	toolMgr, err := tools.OpenManager(solirHome, userHome, policy)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Trust:     trust,
		Bus:       bus.NewEventBus(32),
		Sessions:  sessStore,
		Policy:    policy,
		Tools:     toolMgr,
	})
	if err != nil {
		t.Fatal(err)
	}
	return gw
}

func callGatewayTestRPC(
	t *testing.T,
	clientPipe net.Conn,
	reqID string,
	op clefpb.ClefOp,
	reqMsg proto.Message,
	resMsg proto.Message,
) {
	t.Helper()
	res := callPipeRPC(t, clientPipe, reqID, op, reqMsg)
	if !res.GetOk() {
		t.Fatalf("RPC %s failed: %+v", reqID, res.GetError())
	}
	if resMsg == nil {
		return
	}
	if err := proto.Unmarshal(res.GetPayload(), resMsg); err != nil {
		t.Fatal(err)
	}
}

func initGatewayGitRepo(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"init", "-b", "main"},
		{"config", "user.email", "test@solir.local"},
		{"config", "user.name", "Solir Test"},
		{"add", "README.md"},
		{"commit", "-m", "init"},
	} {
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
		}
	}
}

func TestProjectMainSessionWorktreeThreadLifecycleAndPersistence(t *testing.T) {
	tmp := t.TempDir()
	solirHome := filepath.Join(tmp, "solir-home")
	userHome := filepath.Join(tmp, "user-home")
	repoDir := filepath.Join(userHome, "workspace-repo")
	initGatewayGitRepo(t, repoDir)

	gw := openTestProjectGateway(t, solirHome, userHome)
	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		_ = gw.ServeStream(ctx, serverPipe, PeerContext{
			Principal: auth.Principal{Kind: "local", Name: "Desktop Host"},
			Transport: "unix-socket",
		})
	}()

	var proj clefpb.Project
	callGatewayTestRPC(t, clientPipe, "p1", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name:            "Repo",
		Dir:             repoDir,
		CoordinatorTool: "claude",
	}, &proj)
	if proj.GetMainSessionId() == "" || !proj.GetIsGitRepo() {
		t.Fatalf("expected persisted MainSessionId and IsGitRepo, got %+v", &proj)
	}

	thread := prepareTestThread(t, gw, clientPipe, proj.GetId(), "codex")
	if thread.GetWorktreeMode() != "worktree" || thread.GetWorktreePath() == "" || thread.GetBaseCommit() == "" || thread.GetParentSessionId() != proj.GetMainSessionId() {
		t.Fatalf("expected worktree thread linked to main session, got %+v", &thread)
	}

	if err := os.WriteFile(filepath.Join(thread.GetWorktreePath(), "feature.txt"), []byte("new feature\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	var diffRes clefpb.ProjectDiffResponse
	callGatewayTestRPC(t, clientPipe, "d1", clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, &clefpb.ProjectDiffRequest{
		ProjectId: proj.GetId(),
		SessionId: thread.GetId(),
	}, &diffRes)
	if len(diffRes.GetFiles()) != 1 || diffRes.GetFiles()[0].GetPath() != "feature.txt" {
		t.Fatalf("expected feature.txt in thread diff, got %+v", diffRes.GetFiles())
	}

	var listThreads clefpb.ListThreadsResponse
	callGatewayTestRPC(t, clientPipe, "t1", clefpb.ClefOp_CLEF_OP_PROJECT_LIST_THREADS, &clefpb.ListThreadsRequest{
		ProjectId: proj.GetId(),
	}, &listThreads)
	if len(listThreads.GetThreads()) != 1 || listThreads.GetThreads()[0].GetId() != thread.GetId() || listThreads.GetThreads()[0].GetDiffFileCount() != 1 {
		t.Fatalf("expected 1 worktree thread with diff count 1, got %+v", listThreads.GetThreads())
	}

	cancel()
	_ = clientPipe.Close()
	_ = serverPipe.Close()
	<-serveDone
	_ = gw.Close()

	// Re-open Gateway from disk and confirm Projects + MainSessionId + Worktree Thread persisted.
	gw2 := openTestProjectGateway(t, solirHome, userHome)
	defer func() { _ = gw2.Close() }()
	boot, err := gw2.buildBootstrap()
	if err != nil {
		t.Fatalf("buildBootstrap after restart: %v", err)
	}
	if len(boot.GetProjects()) != 1 || boot.GetProjects()[0].GetMainSessionId() != proj.GetMainSessionId() {
		t.Fatalf("expected restored project with MainSessionId, got %+v", boot.GetProjects())
	}
	if len(boot.GetSessions()) != 2 {
		t.Fatalf("expected 2 restored sessions (main + thread), got %d", len(boot.GetSessions()))
	}

	sPipe2, cPipe2 := net.Pipe()
	ctx2, cancel2 := context.WithCancel(context.Background())
	serveDone2 := make(chan struct{})
	go func() {
		defer close(serveDone2)
		_ = gw2.ServeStream(ctx2, sPipe2, PeerContext{
			Principal: auth.Principal{Kind: "local", Name: "Desktop Host"},
			Transport: "unix-socket",
		})
	}()
	defer func() {
		cancel2()
		_ = cPipe2.Close()
		_ = sPipe2.Close()
		<-serveDone2
	}()

	assertBlockedMerge(t, cPipe2, thread.GetId())
	if _, err := os.Stat(filepath.Join(repoDir, "feature.txt")); !os.IsNotExist(err) {
		t.Fatalf("project changed: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(thread.GetWorktreePath(), "feature.txt"))
	if err != nil || strings.TrimSpace(string(data)) != "new feature" {
		t.Fatal("thread lost after restart")
	}
}

func assertBlockedMerge(t *testing.T, conn net.Conn, sid string) {
	t.Helper()
	res := callPipeRPC(t, conn, "reject-merge", clefpb.ClefOp_CLEF_OP_SESSION_MERGE, &clefpb.MergeSessionRequest{SessionId: sid, CleanupWorktree: true})
	if res.GetOk() || res.GetError().GetReason() != "WORKSPACE_PROTECTED" {
		t.Fatalf("expected merge blocked: %v", res)
	}
}

func prepareTestThread(t *testing.T, gw *Gateway, conn net.Conn, pid, tool string) *clefpb.Session {
	t.Helper()
	var status clefpb.GitStatusResponse
	callGatewayTestRPC(t, conn, "inspect", clefpb.ClefOp_CLEF_OP_GIT_STATUS, &clefpb.GitStatusRequest{ProjectId: pid, InspectBaseline: true}, &status)
	request := &clefpb.CreateSessionRequest{ProjectId: pid, ToolId: tool, ParentSessionId: gw.projectSnapshot(pid).GetMainSessionId()}
	var session clefpb.Session
	created := callKeyedRPC(t, conn, "thread-create", "desktop-key", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, request)
	if !created.GetOk() {
		t.Fatalf("create: %v", created.GetError())
	}
	if err := proto.Unmarshal(created.GetPayload(), &session); err != nil {
		t.Fatal(err)
	}
	again, err := gw.createLocalThread(t.Context(), request, "desktop-key")
	if err != nil || again.GetId() != session.GetId() || session.GetWorktreePath() != "" {
		t.Fatal("creation was not idempotent or materialized a workspace")
	}
	ready, err := gw.preparePromptWorkspace(t.Context(), &session, &clefpb.SendPromptRequest{WorkspaceMode: "write", BaselineMode: "current", BaselineRevision: status.GetBaselineRevision()})
	if err != nil {
		t.Fatal(err)
	}
	return ready
}

func TestSharedWorktreeRejectedAndReferencedCopyProtected(t *testing.T) {
	home := t.TempDir()
	repo := filepath.Join(home, "repo")
	initGatewayGitRepo(t, repo)
	gw := openTestProjectGateway(t, t.TempDir(), home)
	defer func() { _ = gw.Close() }()
	project, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Dir: repo})
	if err != nil {
		t.Fatal(err)
	}
	pid := project.(*clefpb.Project).GetId()
	first, err := gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: pid, UseWorktree: true})
	if err != nil {
		t.Fatal(err)
	}
	listed, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_WORKTREE_LIST, &clefpb.WorktreeListRequest{ProjectId: pid})
	if err != nil {
		t.Fatal(err)
	}
	if len(listed.(*clefpb.WorktreeListResponse).GetWorktrees()) != 2 {
		t.Fatalf("session worktree missing from project list: %v", listed)
	}
	_, err = invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_FORK, &clefpb.ForkSessionRequest{SessionId: first.GetId(), WorktreeMode: "same_worktree"})
	if err == nil {
		t.Fatal("fork must not share an existing workspace")
	}
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_WORKTREE_DELETE, &clefpb.WorktreeDeleteRequest{ProjectId: pid, WorktreeId: first.GetId(), Force: true}); err == nil {
		t.Fatal("manual deletion must reject a referenced worktree")
	}
	if _, err := os.Stat(first.GetWorktreePath()); err != nil {
		t.Fatal(err)
	}
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_DELETE, &clefpb.DeleteSessionRequest{SessionId: first.GetId()}); err == nil {
		t.Fatal("session deletion removed a live copy")
	}
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_SET_ARCHIVED, &clefpb.SetSessionArchivedRequest{SessionId: first.GetId(), Archived: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(first.GetWorktreePath()); err != nil {
		t.Fatalf("archiving destroyed the workspace: %v", err)
	}

}

func TestExplicitWorktreeRequiresGitRepository(t *testing.T) {
	home := t.TempDir()
	gw := openTestProjectGateway(t, t.TempDir(), home)
	defer func() { _ = gw.Close() }()
	repo := filepath.Join(home, "plain")
	if err := os.Mkdir(repo, 0o700); err != nil {
		t.Fatal(err)
	}
	canonicalRepo, err := filepath.EvalSymlinks(repo)
	if err != nil {
		t.Fatal(err)
	}
	project, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Dir: repo})
	if err != nil {
		t.Fatal(err)
	}
	pid := project.(*clefpb.Project).GetId()
	isolated, err := gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: pid, UseWorktree: true})
	if err != nil {
		t.Fatalf("expected sparse isolated workspace for non-Git directory: %v", err)
	}
	if isolated.GetWorktreeMode() != "worktree" || isolated.GetWorktreePath() == "" || workspaceRootsOverlap(isolated.GetWorktreePath(), canonicalRepo) {
		t.Fatalf("isolated work cannot silently run in the project directory: %v", isolated)
	}
	if _, gitErr := os.Lstat(filepath.Join(repo, ".git")); !os.IsNotExist(gitErr) {
		t.Fatal("sparse workspace must not initialize .git in the project directory")
	}
	direct, err := gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: pid})
	if err != nil || direct.GetWorktreeMode() != "direct" {
		t.Fatalf("regular sessions require no git repository: %v %v", direct, err)
	}
	broken := filepath.Join(home, "broken-git")
	if err := os.MkdirAll(filepath.Join(broken, ".git"), 0o700); err != nil {
		t.Fatal(err)
	}
	brokenProj, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Dir: broken})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: brokenProj.(*clefpb.Project).GetId(), UseWorktree: true}); err == nil {
		t.Fatal("isolated work cannot silently ignore a broken or unborn Git repository")
	}
}
