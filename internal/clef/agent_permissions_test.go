package clef

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func requireGuardianSnapshot(t *testing.T, g *Gateway) *clefpb.GuardianPolicy {
	t.Helper()
	policy := g.guardianSnapshot()
	if policy == nil {
		t.Fatal("missing guardian policy snapshot")
	}
	return policy
}

func TestDelegationUsesRootSnapshot(t *testing.T) {
	env := treePermissionFixture(t)
	g := env.gw
	selectTreePermission(t, env, auth.AgentFull)
	peer := &peerConn{peer: PeerContext{Transport: "unix-socket"}}
	req := &clefpb.SendPromptRequest{WorkspaceMode: "coordinate", SessionId: env.mainID, ToolId: "codex"}
	ctx, _, release := g.bindRun(t.Context(), peer, "r1", req)
	defer release()
	child := &clefpb.SendPromptRequest{SessionId: "child", ToolId: "agy", WorkspaceMode: "coordinate"}
	a := g.scopedPermission(env.mainID, "r1", child)
	if a.mode != auth.AgentFull || a.peer != peer || ctx.Value(agentRunKey{}).(agentRun).mode != a.mode {
		t.Fatal("lost root permission")
	}
	change := &clefpb.AgentPermissionChange{ToolId: "codex", SessionId: env.mainID, Mode: auth.AgentAuto, Revision: requireGuardianSnapshot(t, g).Revision}
	if _, err := g.changeAgentPermission(peer, change); err != nil {
		t.Fatal(err)
	}
	if g.permissionFor(peer, req).mode != auth.AgentAuto || g.scopedPermission(env.mainID, "r1", child) != a {
		t.Fatal("next turn changed running tree")
	}
	nested := context.WithValue(t.Context(), agentRunKey{}, a)
	_, _, finish := g.bindRun(nested, peer, "r2", child)
	defer finish()
	leaf := &clefpb.SendPromptRequest{SessionId: "leaf", ToolId: "claude"}
	grant := g.scopedPermission("child", "r2", leaf)
	if grant.mode != auth.AgentFull || grant.run != "r1" || grant.parentRun != "r2" {
		t.Fatal("lost root at depth two")
	}
	if g.scopedPermission("child", "r1", leaf).mode != auth.AgentAsk || g.scopedPermission("child", "r2", &clefpb.SendPromptRequest{ToolId: "unknown"}).mode != auth.AgentAsk {
		t.Fatal("unbound delegation")
	}
	if !g.runPermissionCurrent(a, env.mainID) {
		t.Fatal("mode switch revoked running turn")
	}
	if err := g.guardian.SetPolicy(auth.GuardianPolicy{}); err != nil {
		t.Fatal(err)
	}
	if g.runPermissionCurrent(a, env.mainID) {
		t.Fatal("administrative revocation ignored")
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
	b := structuredStreamBridge{gw: &Gateway{}, workDir: dir, toolID: "agy", ctx: context.WithValue(t.Context(), agentRunKey{}, agentRun{mode: auth.AgentAuto}), conn: &peerConn{peer: PeerContext{Transport: "unix-socket"}}}
	allowed := func(path string) bool {
		p := adapters.ApprovalPrompt{Kind: "workspace_write", Target: path, VerifiedPath: path}
		return b.assessApproval(p).Allows(p.Kind, path)
	}
	for _, path := range []string{"", "file", filepath.Join(dir, "linked", "file"), filepath.Join(dir, ".env"), filepath.Join(dir, "hidden", "config"), filepath.Join(other, "file")} {
		if allowed(path) {
			t.Fatalf("unexpected access to %s", path)
		}
	}
	target := filepath.Join(dir, "cart.py")
	if !allowed(target) {
		t.Fatal("workspace edit missing")
	}
	b.readOnly = true
	if allowed(target) {
		t.Fatal("read-only grant escaped")
	}
}

func TestUnsupportedTreeDestinationRejected(t *testing.T) {
	g := treePermissionFixture(t).gw
	if _, _, _, err := g.assignmentTarget(orchestration.Assignment{ParentRunID: "root"}, "unknown", "", ""); err == nil {
		t.Fatal("accepted unknown delegated runtime")
	}
}

func bindApprovalFixture(t *testing.T, b *structuredStreamBridge) {
	t.Helper()
	g := b.gw
	ctx, _, release := g.bindRun(b.ctx, b.conn, b.runID, &clefpb.SendPromptRequest{SessionId: b.sessionID, ToolId: b.toolID, WorkspaceMode: "write"})
	t.Cleanup(release)
	b.ctx = ctx
	g.runStateMu.Lock()
	g.sessionActivity[b.sessionID] = sessionActivity{tool: b.toolID, runID: b.runID, status: sessionlog.RunRunning}
	g.runStateMu.Unlock()
	t.Cleanup(func() {
		g.runStateMu.Lock()
		delete(g.sessionActivity, b.sessionID)
		g.runStateMu.Unlock()
	})
}

func TestRunPermissionRejectsStaleApproval(t *testing.T) {
	env := treePermissionFixture(t)
	selectTreePermission(t, env, auth.AgentFull)
	peer := &peerConn{peer: PeerContext{Transport: "unix-socket"}}
	g := env.gw
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	b := newStructuredStreamBridge(g, ctx, peer, env.mainID, env.project.Id, "r1", "codex", "", "blk")
	b.workDir = env.project.Dir
	p := adapters.ApprovalPrompt{Kind: "command_execution", Target: treeCommand, VerifiedCommand: true}
	decline := func(reason string) {
		t.Helper()
		if got := b.resolveRuntimeApproval(p); got != "decline" {
			t.Fatalf("%s: got %s", reason, got)
		}
	}
	decline("no binding")
	bindApprovalFixture(t, b)
	if got := b.resolveRuntimeApproval(p); got != "accept" {
		t.Fatalf("current grant: %s", got)
	}
	b.runID = "r2"
	decline("replaced run")
	b.runID = "r1"
	b.conn = &peerConn{peer: peer.peer}
	decline("different local connection")
	b.conn = peer
	b.toolID = "agy"
	decline("different runtime")
	b.toolID = "codex"
	if err := g.guardian.SetPolicy(auth.GuardianPolicy{}); err != nil {
		t.Fatal(err)
	}
	decline("revoked policy")
	cancel()
	decline("cancelled turn")
}

func TestPermissionRuntimeCatalog(t *testing.T) {
	env := treePermissionFixture(t)
	g := env.gw
	dir := t.TempDir()
	for _, id := range []string{"claude", "codex", "agy", "gemini", "qwen"} {
		if err := g.cfg.Tools.SetCustomPath(id, writeMockCLIBin(t, dir, id)); err != nil {
			t.Fatal(err)
		}
	}
	var ids []string
	for _, c := range g.runtimeCLIs(true) {
		ids = append(ids, c.Id)
	}
	if !slices.Equal(ids, adapters.PermissionRuntimes()) {
		t.Fatalf("unexpected scoped catalog %v", ids)
	}
	parent := requireSessionSnapshot(t, g, env.mainID)
	for _, mode := range []string{"coordinate", proposeMode} {
		g.turnModes.Store(parent.Id, mode)
		prompt, scoped := g.coordinatorInstructions(parent, true, false)
		if !scoped || strings.Contains(prompt, "- gemini") || strings.Contains(prompt, "- qwen") || !strings.Contains(prompt, "- agy") {
			t.Fatalf("%s advertised wrong workers: %s", mode, prompt)
		}
	}
	g.turnModes.Delete(parent.Id)
	if _, err := g.prepareSuggestion(parent, "run-proposal", json.RawMessage(`{"cli":"gemini","prompt":"Review docs"}`)); err == nil || !strings.Contains(err.Error(), "unsupported delegated runtime") {
		t.Fatalf("unsupported proposal: %v", err)
	}
	for _, tool := range orchestration.DispatchTools() {
		if strings.Contains(tool.Description, "gemini") || strings.Contains(tool.Description, "qwen") {
			t.Fatalf("unavailable runtime advertised by %s", tool.Name)
		}
	}
	cli, model, _, err := g.assignmentTarget(orchestration.Assignment{ParentRunID: "run-direct", CLI: "agy", Model: "gemini-4-neon"}, "codex", "", "")
	if err != nil || cli != "agy" || model != "gemini-4-neon" {
		t.Fatalf("Antigravity model routed as a separate CLI: %s %s %v", cli, model, err)
	}
}
