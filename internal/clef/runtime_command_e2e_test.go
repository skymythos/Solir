package clef

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const runtimeCommandProvider = "read_only = False\n" + commandProtocol

const commandProtocol = `import json, os, subprocess, sys

tool = os.path.basename(sys.argv[0])
command = "make docs-check"
if "--version" in sys.argv:
    print({"claude":"2.1.0", "codex":"0.177.1", "agy":"1.5.30"}[tool])
    sys.exit()
if "login" in sys.argv:
    print("Signed in as fixture@example.invalid")
    sys.exit()

def emit(**message):
    print(json.dumps(message), flush=True)

def run(allowed):
    if not allowed:
        sys.exit("Command was not authorized")
    subprocess.run(command.split(), check=True, stdout=subprocess.DEVNULL)

def approval(method, **params):
    emit(jsonrpc="2.0", id="check", method=method, params=params)
    reply = json.loads(sys.stdin.readline())
    assert reply["id"] == "check"
    return reply["result"]

def claude():
    emit(type="system", subtype="init", session_id="docs")
    emit(type="control_request", request_id="check", request={
        "subtype":"can_use_tool", "tool_name":"Bash", "input":{"command":command}})
    reply = json.loads(sys.stdin.readline())["response"]
    run(reply["request_id"] == "check" and reply["response"]["behavior"] == "allow")
    emit(type="result", session_id="docs", result="Documentation checked")

def antigravity():
    reply = approval("session/request_permission", sessionId="docs",
        toolCall={"toolCallId":"build", "kind":"execute", "rawInput":{"command":command}},
        options=[{"optionId":"yes","kind":"allow_once"},{"optionId":"no","kind":"reject_once"}])
    run(reply["outcome"]["optionId"] == "yes")
    emit(jsonrpc="2.0", method="session/update", params={"sessionId":"docs","update":{
        "sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Documentation checked"}}})

def codex():
    if read_only:
        with open("README.md") as document:
            assert document.read() == "hello\n"
        text = "The greeting is in README.md"
    else:
        reply = approval("item/commandExecution/requestApproval",
            threadId="docs", turnId="build", itemId="check", kind="command", command=command)
        run(reply["decision"] == "accept")
        text = "Documentation checked"
    emit(jsonrpc="2.0", method="turn/completed", params={"threadId":"docs",
        "turn":{"id":"build","status":"completed"},"text":text})

for line in sys.stdin:
    message = json.loads(line)
    if tool == "claude":
        claude()
        break
    if "id" not in message:
        continue
    method = message["method"]
    result = {}
    if method == "initialize":
        result = {"protocolVersion":1, "agentCapabilities":{"_meta":{
            "antigravity":{"systemPrompt":{"append":True}}}}}
    elif method == "session/new":
        result = {"sessionId":"docs","modes":{"currentModeId":"default","availableModes":[{"id":"default"}]}}
    elif method == "session/prompt":
        antigravity()
        result = {"stopReason":"end_turn"}
    elif method == "thread/start":
        result = {"thread":{"id":"docs"}}
    elif method == "turn/start":
        result = {"turn":{"id":"build"}}
    emit(jsonrpc="2.0", id=message["id"], result=result)
    if method == "turn/start":
        codex()
`

func TestRuntimeCommandPermissionRoundTrip(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires POSIX make and Python")
	}
	for _, tool := range []string{"codex", "claude", "agy"} {
		t.Run(tool, func(t *testing.T) {
			testRuntimeCommand(t, tool)
		})
	}
}

type commandScenario struct {
	name, mode string
	revoke     bool
}

func testRuntimeCommand(t *testing.T, tool string) {
	t.Helper()
	repo := filepath.Join(t.TempDir(), "repo")
	initGatewayGitRepo(t, repo)
	g := openTestProjectGateway(t, t.TempDir(), t.TempDir())
	t.Cleanup(func() {
		if err := g.Close(); err != nil {
			t.Error(err)
		}
	})
	if tool == "codex" {
		setupCodexBinaryAndAuth(t, g, true)
	}
	if err := g.cfg.Tools.SetCustomPath(tool, writeWorktreeProvider(t, tool, runtimeCommandProvider)); err != nil {
		t.Fatal(err)
	}
	peer, key := approvalDesktop(t)
	conn, closePipe := startPeerPipe(t, g, peer)
	t.Cleanup(closePipe)
	var project clefpb.Project
	callGatewayTestRPC(t, conn, "create", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Name: "Docs", Dir: repo, CoordinatorTool: tool}, &project)
	thread := prepareTestThread(t, g, conn, project.Id, tool)
	const makefile = "docs-check:\n\t@echo checked >> proof.txt\n"
	if err := os.WriteFile(filepath.Join(thread.WorktreePath, "Makefile"), []byte(makefile), 0600); err != nil {
		t.Fatal(err)
	}
	for i, scenario := range []commandScenario{
		{name: "auto", mode: auth.AgentAuto},
		{name: "full", mode: auth.AgentFull},
		{name: "revoked", mode: auth.AgentAuto, revoke: true},
	} {
		h := &securityApprovalHarness{conn: conn, pubHex: peer.DevicePubKeyHex, priv: key, scope: clefpb.GrantScope_GRANT_SCOPE_ONCE}
		change := &clefpb.AgentPermissionChange{
			SessionId: thread.Id, ToolId: tool, Revision: requireGuardianSnapshot(t, g).Revision,
			Mode: scenario.mode, ConfirmFull: scenario.mode == auth.AgentFull,
		}
		callGatewayTestRPC(t, conn, "select-"+scenario.name, clefpb.ClefOp_CLEF_OP_GUARDIAN_SET_POLICY, &clefpb.GuardianPolicy{Change: change}, nil)
		scenario.run(t, g, h, thread, i)
		scenario.assertCommandReceipt(t, g.guardian, thread, i+1)
	}
	assertCommandProof(t, repo, 0)
}

func (s commandScenario) run(t *testing.T, g *Gateway, h *securityApprovalHarness, thread *clefpb.Session, previous int) {
	mode := s.name
	t.Helper()
	if err := h.conn.SetDeadline(time.Now().Add(15 * time.Second)); err != nil {
		t.Fatal(err)
	}
	req := &clefpb.SendPromptRequest{SessionId: thread.Id, ToolId: thread.ToolId, WorkspaceMode: "write", Prompt: "Check the documentation"}
	res := callKeyedRPC(t, h.conn, "send-"+mode, "check-"+mode, clefpb.ClefOp_CLEF_OP_SESSION_SEND, req)
	if !res.Ok {
		t.Fatal(res.GetError())
	}
	var sent clefpb.SendPromptResponse
	if err := proto.Unmarshal(res.Payload, &sent); err != nil {
		t.Fatal(err)
	}
	result := s.awaitCommandResult(t, g, h, thread.WorktreePath, previous)
	if sent.RunId == "" || result.RunId != sent.RunId || result.SessionId != thread.Id || result.ToolId != thread.ToolId {
		t.Fatalf("%s: completion mismatch for %q, got %v", mode, sent.RunId, result)
	}
	checkTreeApprovals(t, h, s.mode, sent.RunId)
	if s.revoke {
		assertCommandProof(t, thread.WorktreePath, previous)
		record := g.approvalSnapshot(h.requests[0].ApprovalId)
		if result.Status != sessionlog.RunFailed || record.GetStatus() != clefpb.ApprovalStatus_APPROVAL_STATUS_REJECTED {
			t.Fatalf("revoked command: run %v approval %v", result, record)
		}
		return
	}
	if result.Status != sessionlog.RunDone || result.Error != "" {
		t.Fatalf("%s: expected successful completion of %q, got %v", mode, sent.RunId, result)
	}
	assertCommandProof(t, thread.WorktreePath, previous+1)
}

func (s commandScenario) awaitCommandResult(t *testing.T, g *Gateway, h *securityApprovalHarness, dir string, previous int) *clefpb.TurnEvent {
	mode := s.mode
	t.Helper()
	var metrics liveTaskMetrics
	for metrics.lastEvent == nil {
		kind, data, err := bus.DecodeFrame(h.conn)
		if err != nil {
			t.Fatalf("%s: reading command outcome: %v", mode, err)
		}
		switch kind {
		case bus.FrameKindRPCReq:
			if mode == auth.AgentFull || h.requestCount() != 0 {
				t.Fatalf("unexpected approval request in %s", mode)
			}
			assertCommandProof(t, dir, previous)
			s.respond(t, g, h, data)
		case bus.FrameKindSyncDelta:
			var delta clefpb.SyncDelta
			if err := proto.Unmarshal(data, &delta); err != nil {
				t.Fatal(err)
			}
			metrics.recordDelta(&delta)
		}
	}
	return metrics.lastEvent
}

func (s commandScenario) respond(t *testing.T, g *Gateway, h *securityApprovalHarness, data []byte) {
	t.Helper()
	if s.revoke {
		if err := g.guardian.SetPolicy(auth.GuardianPolicy{}); err != nil {
			t.Fatal(err)
		}
	}
	h.handleApprovalRPC(data)
}

func (s commandScenario) assertCommandReceipt(t *testing.T, guardian *auth.Guardian, thread *clefpb.Session, count int) {
	mode := s.mode
	t.Helper()
	if thread == nil {
		t.Fatalf("%s: missing session for command receipt", mode)
	}
	receipts := guardian.ListReceipts(0, thread.Id)
	if len(receipts) == 0 || len(receipts) != count {
		t.Fatalf("%s: expected %d command receipts, got %v", mode, count, receipts)
	}
	receipt := receipts[0]
	want := auth.GuardianEscalateHuman
	if mode == auth.AgentFull {
		want = auth.GuardianAllowLowRisk
	}
	if receipt.ProjectID != thread.ProjectId || receipt.TargetResource != treeCommand || receipt.Decision != want || !guardian.VerifyReceipt(receipt) {
		t.Fatalf("%s: expected signed %s for %s, got %v", mode, want, treeCommand, receipt)
	}
	if s.revoke {
		t.Logf("%s: %s, signed reply after revocation rejected, zero executions", s.name, treeCommand)
		return
	}
	t.Logf("%s: %s, %s, one execution in the worktree", mode, treeCommand, receipt.Decision)
}

func assertCommandProof(t *testing.T, dir string, count int) {
	t.Helper()
	proof, err := os.ReadFile(filepath.Join(dir, "proof.txt"))
	if count == 0 && os.IsNotExist(err) {
		return
	}
	if err != nil || count == 0 || string(proof) != strings.Repeat("checked\n", count) {
		t.Fatalf("expected %d executions in %s, got %q (%v)", count, dir, proof, err)
	}
}
