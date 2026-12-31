package clef

import (
	"context"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"google.golang.org/protobuf/proto"
)

const quickstartBranch = "docs/quickstart"

func namedWorkspaceRequest(project string) *clefpb.CreateSessionRequest {
	return &clefpb.CreateSessionRequest{
		Title: "Quickstart", ProjectId: project, ToolId: "claude", UseWorktree: true, WorkspaceBranch: quickstartBranch,
	}
}

func createNamedWorkspace(t *testing.T, env *waveTestEnv) *clefpb.Session {
	t.Helper()
	r := callKeyedRPC(t, env.clientPipe, "new-workspace", "quickstart", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, namedWorkspaceRequest(env.project.Id))
	if !r.Ok {
		t.Fatal(r.GetError())
	}
	var s clefpb.Session
	if err := proto.Unmarshal(r.Payload, &s); err != nil {
		t.Fatal(err)
	}
	if s.Id == "" || s.Id == env.mainID || s.WorkspaceId != s.Id || s.ParentSessionId != "" || s.WorktreeMode != "worktree" || s.Branch != quickstartBranch {
		t.Fatalf("unexpected workspace identity: %v", &s)
	}
	head := projects.ResolveGitHead(t.Context(), env.project.Dir)
	if head == "" || s.OriginHead != head || s.BaseCommit == "" || s.WorktreePath == env.project.Dir || s.WorktreePath == "" || projects.ResolveGitHead(t.Context(), s.WorktreePath) != s.BaseCommit {
		t.Fatalf("expected a checkout of %q separate from %q, got %v", head, env.project.Dir, &s)
	}
	return &s
}

func checkWorkspaceDirectory(t *testing.T, g *Gateway, id, mode, want string, readOnly bool) {
	t.Helper()
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	dir, read, err := g.turnDirectory(layout, &clefpb.SendPromptRequest{SessionId: id, WorkspaceMode: mode})
	if err != nil || dir != want || read != readOnly {
		t.Fatalf("session %q %s resolved to %q read-only %t (%v), want %q read-only %t", id, mode, dir, read, err, want, readOnly)
	}
}

func TestWorkspaceFlowSwitchAndReentry(t *testing.T) {
	env := newWaveTestEnv(t)
	source := env.project.Dir
	if err := os.WriteFile(filepath.Join(source, "README.md"), []byte("pending\n"), 0600); err != nil {
		t.Fatal(err)
	}
	workspace := createNamedWorkspace(t, env)
	if got, err := os.ReadFile(filepath.Join(workspace.WorktreePath, "README.md")); err != nil || string(got) != "hello\n" {
		t.Fatalf("checkout copied uncommitted changes: %q (%v)", got, err)
	}
	if again := createNamedWorkspace(t, env); again.Id != workspace.Id || again.WorktreePath != workspace.WorktreePath {
		t.Fatalf("retry created a different workspace: %v", again)
	}
	for _, root := range []*clefpb.Session{workspace, env.gw.sessionSnapshot(env.mainID)} {
		dir := source
		if root.Id == workspace.Id {
			dir = workspace.WorktreePath
		}
		var linked clefpb.Session
		callGatewayTestRPC(t, env.clientPipe, "reopen-"+root.Id, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{Title: "Follow-up", ProjectId: env.project.Id, ToolId: "codex", WorkspaceId: root.Id}, &linked)
		if linked.WorkspaceId != root.Id || linked.Id == root.Id || linked.ParentSessionId != "" || linked.WorktreeMode != "linked" {
			t.Fatalf("conversation lost its workspace: %v", &linked)
		}
		checkWorkspaceDirectory(t, env.gw, linked.Id, "workspace", dir, false)
		checkWorkspaceDirectory(t, env.gw, linked.Id, "read", dir, true)
		checkWorkspaceDirectory(t, env.gw, root.Id, "workspace", dir, false)
	}
	if got, err := os.ReadFile(filepath.Join(source, "README.md")); err != nil || string(got) != "pending\n" {
		t.Fatalf("source changed during workspace switch: %q (%v)", got, err)
	}
}

func TestWorkspaceFlowMissingRootStopsBeforeExecution(t *testing.T) {
	env := newWaveTestEnv(t)
	root := createNamedWorkspace(t, env)
	var linked clefpb.Session
	callGatewayTestRPC(t, env.clientPipe, "follow", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{ProjectId: env.project.Id, WorkspaceId: root.Id, ToolId: "claude"}, &linked)
	var launches atomic.Int32
	env.gw.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		launches.Add(1)
		return parsedCLIOutput{Text: "unexpected launch"}, nil
	}
	if err := os.Rename(root.WorktreePath, root.WorktreePath+"-moved"); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{root.Id, linked.Id} {
		req := &clefpb.SendPromptRequest{SessionId: id, ToolId: "claude", WorkspaceMode: "workspace", Prompt: "Correct the greeting"}
		callGatewayTestRPCExpectErr(t, env.clientPipe, "missing-"+id, clefpb.ClefOp_CLEF_OP_SESSION_SEND, req)
	}
	env.gw.asyncWG.Wait()
	if launches.Load() != 0 {
		t.Fatalf("launched %d turns in an unavailable workspace", launches.Load())
	}
	checkWorkspaceDirectory(t, env.gw, env.mainID, "workspace", env.project.Dir, false)
	if err := os.Rename(root.WorktreePath+"-moved", root.WorktreePath); err != nil {
		t.Fatal(err)
	}
	checkWorkspaceDirectory(t, env.gw, linked.Id, "workspace", root.WorktreePath, false)
}
