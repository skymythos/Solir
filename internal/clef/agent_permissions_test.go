package clef

import (
	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"os"
	"path/filepath"
	"testing"
)

func TestDelegationUsesChildPermissionSnapshot(t *testing.T) {
	g := openRealCodexGateway(t, t.TempDir(), t.TempDir())
	t.Cleanup(func() {
		if err := g.Close(); err != nil {
			t.Error(err)
		}
	})
	if err := g.guardian.UpdatePermission("agy", "", auth.AgentAsk, 0, false); err != nil {
		t.Fatal(err)
	}
	peer := &peerConn{peer: PeerContext{Transport: "unix-socket"}}
	ctx, _, release := g.bindRun(t.Context(), peer, "r1", &clefpb.SendPromptRequest{WorkspaceMode: "coordinate", SessionId: "parent", ToolId: "codex"})
	defer release()
	g.turnModes.Store("parent", "coordinate")
	a := g.sessionActivity["parent"]
	a.runID = "r1"
	g.sessionActivity["parent"] = a
	req := &clefpb.SendPromptRequest{SessionId: "child", ToolId: "agy", WorkspaceMode: "write"}
	permission := g.childPermission("parent", req)
	if permission.mode != auth.AgentAsk || permission.peer != peer {
		t.Fatal("child did not inherit the correct authority")
	}
	if err := g.guardian.UpdatePermission("agy", "", auth.AgentAuto, 1, false); err != nil {
		t.Fatal(err)
	}
	if permission.mode != auth.AgentAsk || g.childPermission("parent", req).mode != auth.AgentAuto {
		t.Fatal("policy change affected an active run")
	}
	if ctx.Value(agentRunKey{}).(agentRun).mode != auth.AgentAuto {
		t.Fatal("child changed the parent")
	}
	if g.childPermission("another", req).mode != auth.AgentAsk {
		t.Fatal("missing peer must fail closed")
	}
}
func TestScopedWorkspaceEdit(t *testing.T) {
	dir := t.TempDir()
	other := t.TempDir()
	if err := os.Symlink(other, filepath.Join(dir, "linked")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, ".git"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(".git", filepath.Join(dir, "hidden")); err != nil {
		t.Fatal(err)
	}
	b := structuredStreamBridge{gw: &Gateway{}, workDir: dir, toolID: "agy", conn: &peerConn{peer: PeerContext{Transport: "unix-socket"}}}
	for _, path := range []string{"", "file", filepath.Join(dir, "linked", "file"), filepath.Join(dir, ".env"), filepath.Join(dir, "hidden", "config"), filepath.Join(other, "file")} {
		if b.withinAgentScope("workspace_write", adapters.ApprovalPrompt{ImpactScope: path}) {
			t.Fatalf("unexpected access to %s", path)
		}
	}
	prompt := adapters.ApprovalPrompt{ImpactScope: filepath.Join(dir, "cart.py")}
	if !b.withinAgentScope("workspace_write", prompt) {
		t.Fatal("workspace edit missing")
	}
	b.readOnly = true
	if b.withinAgentScope("workspace_write", prompt) {
		t.Fatal("read-only grant escaped")
	}
}
