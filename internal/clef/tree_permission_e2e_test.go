package clef

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"google.golang.org/protobuf/proto"
)

func treePermissionFixture(t *testing.T) *waveTestEnv {
	t.Helper()
	return permissionTreeWithCoordinator(t, "codex")
}

func permissionTreeWithCoordinator(t *testing.T, tool string) *waveTestEnv {
	t.Helper()
	tmp := t.TempDir()
	user := filepath.Join(tmp, "user")
	repo := filepath.Join(user, "repo")
	initGatewayGitRepo(t, repo)
	g := openTestProjectGateway(t, filepath.Join(tmp, "solir"), user)
	t.Cleanup(func() {
		if err := g.Close(); err != nil {
			t.Error(err)
		}
	})
	peer, key := approvalDesktop(t)
	pipe, closePipe := startPeerPipe(t, g, peer)
	t.Cleanup(closePipe)
	var project clefpb.Project
	callGatewayTestRPC(t, pipe, "create", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Name: "Tree", Dir: repo, CoordinatorTool: tool}, &project)
	env := deliveryFixture(t, &coordinationRestart{g: g, project: project.Id, parent: project.MainSessionId})
	env.clientPipe, env.devPubHex, env.devPriv = pipe, peer.DevicePubKeyHex, key
	return env
}

func selectTreePermission(t *testing.T, env *waveTestEnv, mode string) {
	t.Helper()
	g := env.gw
	if err := g.guardian.SetPolicy(auth.GuardianPolicy{}); err != nil {
		t.Fatal(err)
	}
	change := &clefpb.AgentPermissionChange{
		ToolId: g.sessionSnapshot(env.mainID).ToolId, SessionId: env.mainID, Mode: mode, Revision: g.guardianSnapshot().Revision, ConfirmFull: mode == auth.AgentFull,
	}
	var policy clefpb.GuardianPolicy
	callGatewayTestRPC(t, env.clientPipe, "select", clefpb.ClefOp_CLEF_OP_GUARDIAN_SET_POLICY, &clefpb.GuardianPolicy{Change: change}, &policy)
	if policy.Revision <= change.Revision || policy.AgentModes[change.ToolId+":"+env.mainID] != mode || policy.AgentModes["agy"] != auth.AgentAsk {
		t.Fatalf("selection did not stay scoped to the coordinator: %v", &policy)
	}
}

const treeCommand = "make docs-check"

func treeCommandApproval(ctx context.Context, env *waveTestEnv, req *clefpb.SendPromptRequest, run agentRun) error {
	g := env.gw
	sid := req.SessionId
	id := g.runSnapshot(sid).GetRunId()
	bridge := newStructuredStreamBridge(g, ctx, run.peer, sid, env.project.Id, id, req.ToolId, req.Model, "blk-a-"+id)
	bridge.workDir = g.sessionSnapshot(sid).GetWorktreePath()
	prompt := adapters.ApprovalPrompt{RequestID: "docs-check", Kind: "execute", Target: treeCommand, VerifiedCommand: true}
	if decision := bridge.resolveRuntimeApproval(prompt); decision != "accept" {
		return fmt.Errorf("command decision: %s", decision)
	}
	return nil
}

func checkTreeApprovals(t *testing.T, h *securityApprovalHarness, mode, editRun string) {
	t.Helper()
	h.mu.Lock()
	defer h.mu.Unlock()
	if mode == auth.AgentFull {
		if len(h.requests) != 0 {
			t.Fatalf("Full Access asked for %v", h.requests)
		}
		return
	}
	if len(h.requests) != 1 || h.requests[0].RunId != editRun || h.requests[0].TargetResource != treeCommand {
		t.Fatalf("expected one Auto approval on the edit run, got %v", h.requests)
	}
}

func runPermissionTree(t *testing.T, env *waveTestEnv, mode string) {
	t.Helper()
	g := env.gw
	ready := make(chan struct{})
	var receipt clefpb.SendPromptResponse
	turns := &deliveryTurns{env: env, writes: []string{"repaired"}}
	g.toolExecHook = func(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		<-ready
		run, ok := ctx.Value(agentRunKey{}).(agentRun)
		if !ok || run.mode != mode || run.root != env.mainID || run.run == "" || run.run != receipt.RunId {
			return parsedCLIOutput{}, fmt.Errorf("%s %s received permission %q from %q/%q, want %q from %q/%q", req.ToolId, req.WorkspaceMode, run.mode, run.root, run.run, mode, env.mainID, receipt.RunId)
		}
		if req.WorkspaceMode == "write" {
			if err := treeCommandApproval(ctx, env, req, run); err != nil {
				return parsedCLIOutput{}, err
			}
		}
		if req.SessionId != env.mainID || req.WorkspaceMode != "coordinate" {
			return turns.respond(ctx, req)
		}
		for _, input := range []string{
			`{"title":"Read","cli":"claude","prompt":"Find the greeting","use_worktree":false}`,
			`{"title":"Edit","cli":"agy","prompt":"Correct the greeting","use_worktree":true}`,
		} {
			if _, err := g.coordDispatchThread(ctx, env.project.Id, env.mainID, json.RawMessage(input)); err != nil {
				return parsedCLIOutput{}, err
			}
		}
		return parsedCLIOutput{Text: "Dispatched"}, nil
	}
	h := sendPermissionTree(t, env, mode, &receipt, ready)
	checkTreeDelivery(t, turns, receipt.RunId, mode)
	checkTreeApprovals(t, h, mode, turns.edits[0])
}

func sendPermissionTree(t *testing.T, env *waveTestEnv, mode string, receipt *clefpb.SendPromptResponse, ready chan struct{}) *securityApprovalHarness {
	t.Helper()
	req := &clefpb.SendPromptRequest{SessionId: env.mainID, ToolId: env.gw.sessionSnapshot(env.mainID).ToolId, WorkspaceMode: "coordinate", Prompt: "Investigate and correct the greeting"}
	res := callKeyedRPC(t, env.clientPipe, "send", "coordinate-"+mode, clefpb.ClefOp_CLEF_OP_SESSION_SEND, req)
	h := &securityApprovalHarness{conn: env.clientPipe, priv: env.devPriv, pubHex: env.devPubHex, scope: clefpb.GrantScope_GRANT_SCOPE_ONCE, done: make(chan struct{})}
	go h.readLoop()
	t.Cleanup(func() {
		if err := env.clientPipe.Close(); err != nil {
			t.Error(err)
		}
		<-h.done
	})
	err := proto.Unmarshal(res.Payload, receipt)
	close(ready)
	if !res.Ok {
		t.Fatal(res.GetError())
	}
	if err != nil {
		t.Fatal(err)
	}
	env.gw.asyncWG.Wait()
	return h
}

func checkTreeDelivery(t *testing.T, turns *deliveryTurns, runID, mode string) {
	t.Helper()
	env := turns.env
	g := env.gw
	proof := g.sessionSnapshot(env.mainID).GetVerifiedChange()
	if len(turns.reads) != 1 || len(turns.edits) != 1 || len(turns.reviews) != 1 || len(proof.GetSources()) != 1 {
		t.Fatalf("reads %v edits %v reviews %d proof %v output %s", turns.reads, turns.edits, len(turns.reviews), proof, g.lastSessionOutput(env.mainID))
	}
	if proof.Sources[0].RunId != turns.edits[0] || proof.VerificationRunId != runID || proof.Commit == "" {
		t.Fatalf("invalid verification receipt: %v", proof)
	}
	requireLiveVerification(t, env, runID, proof.Commit)
	if _, retained := g.dispatchGrants.Load(runID); retained {
		t.Fatal("completed wave retained its dispatch authority")
	}
	if len(g.coordinationSnapshot().Pending) != 0 {
		t.Fatal("completed wave left pending work")
	}
	children := g.orch.ListAllSubagents()
	if len(children) != 2 {
		t.Fatalf("expected two child activities, got %v", children)
	}
	want := map[string]string{"claude": turns.reads[0], "agy": turns.edits[0]}
	for _, child := range children {
		if child.ParentSessionId != env.mainID || child.Permission != mode || child.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED || child.RunId != want[child.ToolId] {
			t.Fatalf("wrong completion activity: %v", child)
		}
		delete(want, child.ToolId)
	}
}

func TestTreePermissionCoordinatorDelivery(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires POSIX verification commands")
	}
	for _, mode := range []string{auth.AgentAuto, auth.AgentFull} {
		t.Run(mode, func(t *testing.T) {
			env := treePermissionFixture(t)
			selectTreePermission(t, env, mode)
			runPermissionTree(t, env, mode)
		})
	}
}
