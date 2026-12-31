package clef

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

const workspaceCoordinatorProvider = `import json, os, sys
if "--version" not in sys.argv and "SOLIR_COORDINATOR_TOKEN" not in os.environ:
    review = sys.stdin.readline()
    json.loads(review)
    assert "shared execution target" in review and "[Turn evidence " in review, review
    print(json.dumps({"type":"system","subtype":"init","session_id":"coordinator"}))
    print(json.dumps({"type":"result","session_id":"coordinator","result":"Checked the workspace"}))
    sys.exit()
if "--version" not in sys.argv:
    with open("coordinator.txt", "w") as marker:
        marker.write("selected")
` + delegationCoordinator

const workspaceReadProvider = `import sys
if "app-server" in sys.argv:
    with open("coordinator.txt") as marker:
        assert marker.read() == "selected"
read_only = True
` + commandProtocol

func installWorkspaceProviders(t *testing.T, env *waveTestEnv) {
	t.Helper()
	g := env.gw
	setupCodexBinaryAndAuth(t, g, true)
	for tool, program := range map[string]string{"codex": workspaceReadProvider, "claude": workspaceCoordinatorProvider, "agy": runtimeCommandProvider} {
		if err := g.cfg.Tools.SetCustomPath(tool, writeWorktreeProvider(t, tool, program)); err != nil {
			t.Fatal(err)
		}
	}
	const makefile = "docs-check:\n\t@test -f coordinator.txt\n\t@echo checked >> proof.txt\n"
	if err := os.WriteFile(filepath.Join(env.project.Dir, "Makefile"), []byte(makefile), 0600); err != nil {
		t.Fatal(err)
	}
	runGitForTest(t, env.project.Dir, "add", "Makefile")
	runGitForTest(t, env.project.Dir, "commit", "-m", "test: add workspace command")
}

func waitWorkspaceApproval(t *testing.T, env *waveTestEnv) []byte {
	t.Helper()
	if err := env.clientPipe.SetReadDeadline(time.Now().Add(12 * time.Second)); err != nil {
		t.Fatal(err)
	}
	for {
		kind, body, err := bus.DecodeFrame(env.clientPipe)
		if err != nil {
			t.Fatalf("waiting for approval: %v, parent %v / %s, children %v", err, env.gw.runSnapshot(env.mainID), env.gw.lastSessionOutput(env.mainID), env.gw.orch.ListAllSubagents())
		}
		if kind == bus.FrameKindRPCReq {
			if err := env.clientPipe.SetReadDeadline(time.Time{}); err != nil {
				t.Fatal(err)
			}
			return body
		}
	}
}

func runWorkspaceDelegation(t *testing.T, env *waveTestEnv, mode, selected, otherRoot, otherDir string, scope clefpb.GrantScope) {
	t.Helper()
	g := env.gw
	req := &clefpb.SendPromptRequest{SessionId: env.mainID, ToolId: "claude", WorkspaceMode: "workspace", Prompt: "Investigate and correct the greeting"}
	res := callKeyedRPC(t, env.clientPipe, "send", "workspace-"+mode, clefpb.ClefOp_CLEF_OP_SESSION_SEND, req)
	if !res.Ok {
		t.Fatal(res.GetError())
	}
	var sent clefpb.SendPromptResponse
	if err := proto.Unmarshal(res.Payload, &sent); err != nil {
		t.Fatal(err)
	}
	h := &securityApprovalHarness{conn: env.clientPipe, pubHex: env.devPubHex, priv: env.devPriv, scope: scope, done: make(chan struct{})}
	var pending []byte
	if mode == auth.AgentAuto {
		pending = waitWorkspaceApproval(t, env)
		assertCommandProof(t, selected, 0)
	}
	peer, _ := approvalDesktop(t)
	conn, closePipe := startPeerPipe(t, g, peer)
	defer closePipe()
	var switched clefpb.Session
	callGatewayTestRPC(t, conn, "switch", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{ProjectId: env.project.Id, WorkspaceId: otherRoot, ToolId: "claude"}, &switched)
	checkWorkspaceDirectory(t, g, switched.Id, "workspace", otherDir, false)
	if pending != nil {
		h.handleApprovalRPC(pending)
	}
	go h.readLoop()
	t.Cleanup(func() {
		if err := h.conn.Close(); err != nil {
			t.Error(err)
		}
		<-h.done
	})
	g.asyncWG.Wait()
	assertCommandProof(t, otherDir, 0)
	if _, err := os.Stat(filepath.Join(otherDir, "coordinator.txt")); !os.IsNotExist(err) {
		t.Fatalf("parent wrote to the other workspace: %v", err)
	}
	if scope == clefpb.GrantScope_GRANT_SCOPE_DENY {
		assertCommandProof(t, selected, 0)
		checkWorkspaceDenial(t, g, h, sent.RunId)
		return
	}
	if output := g.lastSessionOutput(env.mainID); output != "Checked the workspace" {
		t.Fatalf("workspace completion was not reported by the coordinator: %q", output)
	}
	assertCommandProof(t, selected, 1)
	editRun := checkWorkspaceWorkers(t, env, mode, selected, sent.RunId)
	checkTreeApprovals(t, h, mode, editRun)
}

func checkWorkspaceDenial(t *testing.T, g *Gateway, h *securityApprovalHarness, rootRun string) {
	t.Helper()
	if h.requestCount() != 1 {
		t.Fatalf("expected one signed denial, got %d requests", h.requestCount())
	}
	request := h.requests[0]
	record := g.approvalSnapshot(request.ApprovalId)
	if record == nil {
		t.Fatalf("missing approval record for %q", request.ApprovalId)
	}
	if record.Status != clefpb.ApprovalStatus_APPROVAL_STATUS_REJECTED || record.GrantScope != clefpb.GrantScope_GRANT_SCOPE_DENY || record.ServerStampHex == "" || record.RunId != request.RunId || request.TargetResource != treeCommand {
		t.Fatalf("expected a signed rejection of %s: %v", treeCommand, record)
	}
	child := g.runSnapshot(record.SessionId)
	if child.GetToolId() != "agy" || child.GetRunId() != record.RunId || child.GetStatus() != sessionlog.RunFailed {
		t.Fatalf("rejected command did not stop the affected run: %v", child)
	}
	if _, ok := g.dispatchGrants.Load(rootRun); ok {
		t.Fatal("rejected run retained its dispatch authority")
	}
}

func checkWorkspaceWorkers(t *testing.T, env *waveTestEnv, mode, selected, rootRun string) string {
	t.Helper()
	g := env.gw
	children := g.orch.ListAllSubagents()
	if rootRun == "" || len(children) != 2 || g.runSnapshot(env.mainID).GetStatus() != sessionlog.RunDone {
		t.Fatalf("expected two children of %q, got %v, parent %v / %s", rootRun, children, g.runSnapshot(env.mainID), g.lastSessionOutput(env.mainID))
	}
	owner := requireSessionSnapshot(t, g, env.mainID).WorkspaceId
	if owner == "" {
		owner = env.mainID
	}
	expected := map[string]bool{"codex": true, "agy": false}
	var editRun string
	for _, child := range children {
		readOnly, ok := expected[child.ToolId]
		if !ok || child.ParentSessionId != env.mainID || child.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED || child.Permission != mode {
			t.Fatalf("unexpected child %v / %s", child, g.lastSessionOutput(child.ChildSessionId))
		}
		delete(expected, child.ToolId)
		s := requireSessionSnapshot(t, g, child.ChildSessionId)
		if s.GetWorkspaceId() != owner || s.WorktreeMode != "linked" || s.ParentSessionId != env.mainID {
			t.Fatalf("child detached from %q: %v", env.mainID, s)
		}
		if readOnly {
			checkWorkspaceDirectory(t, g, s.Id, "read", selected, true)
			continue
		}
		checkWorkspaceDirectory(t, g, s.Id, "write", selected, false)
		if len(child.ChangedFiles) != 1 || child.ChangedFiles[0] != "proof.txt" {
			t.Fatalf("edit receipt attributed work from another task: %v", child)
		}
		editRun = child.RunId
		commandScenario{mode: mode}.assertCommandReceipt(t, g.guardian, s, 1)
	}
	if _, ok := g.dispatchGrants.Load(rootRun); ok || len(g.coordinationSnapshot().Pending) > 0 {
		t.Fatalf("completed workspace run %q retained authority or work", rootRun)
	}
	return editRun
}

func TestWorkspaceFlowRuntimeDelegation(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires Unix sockets, make and Python")
	}
	for _, test := range []struct{ location, mode string }{
		{"original", auth.AgentAuto}, {"original", auth.AgentFull},
		{"isolated", auth.AgentAuto}, {"isolated", auth.AgentFull},
		{"reopened", auth.AgentFull},
	} {
		t.Run(test.location+"/"+test.mode, func(t *testing.T) {
			env := newWaveTestEnv(t)
			installWorkspaceProviders(t, env)
			named := createNamedWorkspace(t, env)
			selected, other, otherRoot := env.project.Dir, named.WorktreePath, named.Id
			if test.location != "original" {
				env.mainID, otherRoot = named.Id, env.mainID
				selected, other = other, selected
			}
			if test.location == "reopened" {
				var chat clefpb.Session
				callGatewayTestRPC(t, env.clientPipe, "reopen", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{ProjectId: env.project.Id, WorkspaceId: named.Id, ToolId: "claude"}, &chat)
				env.mainID = chat.Id
			}
			selectTreePermission(t, env, test.mode)
			runWorkspaceDelegation(t, env, test.mode, selected, otherRoot, other, clefpb.GrantScope_GRANT_SCOPE_ONCE)
		})
	}
}

func TestWorkspaceFlowSignedDenial(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires Unix sockets, make and Python")
	}
	env := newWaveTestEnv(t)
	installWorkspaceProviders(t, env)
	named := createNamedWorkspace(t, env)
	env.mainID = named.Id
	selectTreePermission(t, env, auth.AgentAuto)
	runWorkspaceDelegation(t, env, auth.AgentAuto, named.WorktreePath, env.project.MainSessionId, env.project.Dir, clefpb.GrantScope_GRANT_SCOPE_DENY)
}
