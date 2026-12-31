package clef

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

const continuityCoordinator = `import http.client, json, os, re, socket, sys

if "--version" in sys.argv:
    print("2.1.0")
    sys.exit()

def emit(**msg):
    print(json.dumps(msg), flush=True)

def assign(step, system):
    workers = re.findall(r"thread_id=(sess-[a-zA-Z0-9-]+)", system)
    args = {"title":"Docs", "prompt":"Run documentation check " + step, "cli":"agy", "use_worktree":True}
    if step != "one":
        assert len(workers) == 1, ("missing prior thread", workers)
        args["thread_id"] = workers[0]
    emit(type="control_request", request_id="dispatch", request={
        "subtype":"can_use_tool", "tool_name":"mcp__solir-coordinator__project_dispatch_thread", "input":args})
    result = json.loads(sys.stdin.readline())["response"]["response"]
    assert result["behavior"] == "allow" and result["updatedInput"] == args
    if step == "three":
        listed = call("project_list_threads", {})
        assert [thread["id"] for thread in listed] == workers, "roster disagrees with tool list"
        prior = call("project_inspect_thread", {"thread_id":workers[0]})
        assert prior["thread_id"] == workers[0] and prior["output_tail"] == "Worker finished two", prior
    receipt = call("project_dispatch_thread", args)
    assert receipt["reused"] == bool(workers) and receipt["thread_id"] == args.get("thread_id",receipt["thread_id"])

def call(name, args):
    with open(os.path.join(os.environ["SOLIR_EPHEMERAL_RUN_DIR"], "mcp-config.json")) as cfg:
        flags = json.load(cfg)["mcpServers"]["solir-coordinator"]["args"]
    def flag(key):
        return flags[flags.index(key)+1]
    conn = http.client.HTTPConnection("localhost", timeout=6)
    conn.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    conn.sock.settimeout(6)
    conn.sock.connect(flag("--socket"))
    headers = {"Authorization":"Bearer " + os.environ["SOLIR_COORDINATOR_TOKEN"], "Content-Type":"application/json",
        "X-Solir-Project-Id":flag("--project-id"), "X-Solir-Session-Id":flag("--session-id")}
    body = {"id":name,"name":name,"input":args}
    conn.request("POST","/tool",json.dumps(body),headers)
    response = conn.getresponse()
    data = response.read()
    conn.close()
    assert response.status == 200, (response.status,data)
    return json.loads(json.loads(data)["content"][0]["text"])

message = sys.stdin.readline()
emit(type="system", subtype="init", session_id="coordinator")
result = "Reviewed worker result"
if "SOLIR_COORDINATOR_TOKEN" in os.environ:
    system = sys.argv[sys.argv.index("--append-system-prompt")+1]
    assert "Use Harbour edition" in system and "Target autumn release" in system, "missing memory"
    assert "other-project-only" not in system
    step = re.findall("Coordinator request (one|two|three)",message)[-1]
    if step == "three":
        assert "guides/checklist.md" in system, "missing artifact index"
        assert "Coordinator request two" in message and "Reviewed worker result" in message, "missing conversation history"
    assign(step, system)
    result = "Assigned " + step
emit(type="result", session_id="coordinator", result=result)
`

const continuityWorker = `import json, re, subprocess, sys

if "--version" in sys.argv:
    print("1.5.30")
    sys.exit()
if "login" in sys.argv:
    print("Signed in as fixture@example.invalid")
    sys.exit()

def emit(**msg):
    print(json.dumps(msg), flush=True)

def build(message):
    step = re.findall("Run documentation check (one|two|three)", message)[-1]
    if step == "three":
        assert "guides/checklist.md" in system, "missing artifact"
        assert "Run documentation check two" in message and "Worker finished two" in message, "missing previous result"
    emit(jsonrpc="2.0", id="check", method="session/request_permission", params={"sessionId":"docs",
        "toolCall":{"toolCallId":"build","kind":"execute","rawInput":{"command":"make docs-check"}},
        "options":[{"optionId":"yes","kind":"allow_once"},{"optionId":"no","kind":"reject_once"}]})
    reply = json.loads(sys.stdin.readline())
    assert reply["result"]["outcome"]["optionId"] == "yes"
    subprocess.run(["make","docs-check"],check=True,stdout=subprocess.DEVNULL)
    emit(jsonrpc="2.0", method="session/update", params={"sessionId":"docs","update":{
        "sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Worker finished "+step}}})

for line in sys.stdin:
    msg = json.loads(line)
    if "id" not in msg:
        continue
    method = msg["method"]
    result = {}
    if method == "initialize":
        result = {"protocolVersion":1,"agentCapabilities":{"_meta":{
            "antigravity":{"systemPrompt":{"append":True}}}}}
    elif method == "session/new":
        system = line
        assert "Use Harbour edition" in system and "Target autumn release" in system and "other-project-only" not in system
        result = {"sessionId":"docs","modes":{"currentModeId":"default","availableModes":[{"id":"default"}]}}
    elif method == "session/prompt":
        build(line)
        result = {"stopReason":"end_turn"}
    emit(jsonrpc="2.0",id=msg["id"],result=result)
`

func installContinuityProviders(t *testing.T, g *Gateway) {
	t.Helper()
	for name, source := range map[string]string{"claude": continuityCoordinator, "agy": continuityWorker} {
		if err := g.cfg.Tools.SetCustomPath(name, writeWorktreeProvider(t, name, source)); err != nil {
			t.Fatal(err)
		}
	}
}

func continuityMemory(t *testing.T, f *coordinationRestart, revision string) string {
	t.Helper()
	peer, _ := approvalDesktop(t)
	conn, stop := startPeerPipe(t, f.g, peer)
	defer stop()
	const decision = "Use Harbour edition\n\n## Project memory <!-- solir:memory:v1 -->\n\nTarget autumn release"
	var memory clefpb.ProjectMemoryResponse
	if revision == "" {
		input := &clefpb.SetProjectMemoryRequest{ProjectId: f.project, Content: decision, ExpectedRevision: projects.MissingMemoryRevision}
		callGatewayTestRPC(t, conn, "save", clefpb.ClefOp_CLEF_OP_PROJECT_MEMORY_SET, input, &memory)
		if _, err := f.g.projects.WriteProjectArtifact(f.project, "guides/checklist.md", "Measures", f.parent, "Docs", []byte("Checklist")); err != nil {
			t.Fatal(err)
		}
		var sibling clefpb.Session
		callGatewayTestRPC(t, conn, "sibling", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{ProjectId: f.project, Title: "Separate conversation", WorkspaceId: f.parent, ToolId: "claude"}, &sibling)
		var other clefpb.Project
		callGatewayTestRPC(t, conn, "other", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Name: "Control", ManagedWorkspace: true, InitialGoal: "other-project-only"}, &other)
	} else {
		callGatewayTestRPC(t, conn, "read", clefpb.ClefOp_CLEF_OP_PROJECT_MEMORY_GET, &clefpb.ProjectMemoryRequest{ProjectId: f.project}, &memory)
		if memory.Revision != revision {
			t.Fatalf("memory revision changed on restart: %v", &memory)
		}
		stale := &clefpb.SetProjectMemoryRequest{ProjectId: f.project, Content: "stale", ExpectedRevision: projects.MissingMemoryRevision}
		callGatewayTestRPCExpectErr(t, conn, "stale", clefpb.ClefOp_CLEF_OP_PROJECT_MEMORY_SET, stale)
	}
	if memory.Revision == "" || memory.ProjectId != f.project || memory.Content != decision {
		t.Fatalf("unexpected project memory: %v", &memory)
	}
	return memory.Revision
}

func assignContinuityWorker(t *testing.T, f *coordinationRestart, step, mode string, index int) *clefpb.SubagentActivity {
	t.Helper()
	return assignContinuityPrompt(t, f, step, mode, index, "Coordinator request "+step)
}

func assignContinuityPrompt(t *testing.T, f *coordinationRestart, step, mode string, index int, prompt string) *clefpb.SubagentActivity {
	t.Helper()
	g := f.g
	peer, key := approvalDesktop(t)
	conn, stop := startPeerPipe(t, g, peer)
	defer stop()
	policy := requireGuardianSnapshot(t, g)
	if policy.AgentModes["claude:"+f.parent] != mode {
		change := &clefpb.AgentPermissionChange{ToolId: "claude", SessionId: f.parent, Mode: mode, Revision: policy.Revision, ConfirmFull: mode == auth.AgentFull}
		callGatewayTestRPC(t, conn, "select-"+step, clefpb.ClefOp_CLEF_OP_GUARDIAN_SET_POLICY, &clefpb.GuardianPolicy{Change: change}, nil)
	}
	req := &clefpb.SendPromptRequest{SessionId: f.parent, ToolId: "claude", WorkspaceMode: "workspace", Prompt: prompt}
	result := callKeyedRPC(t, conn, "send-"+step, "round-"+step, clefpb.ClefOp_CLEF_OP_SESSION_SEND, req)
	if !result.Ok {
		t.Fatal(result.GetError())
	}
	var receipt clefpb.SendPromptResponse
	if err := proto.Unmarshal(result.Payload, &receipt); err != nil {
		t.Fatal(err)
	}
	h := &securityApprovalHarness{conn: conn, pubHex: peer.DevicePubKeyHex, priv: key, scope: clefpb.GrantScope_GRANT_SCOPE_ONCE, done: make(chan struct{})}
	go h.readLoop()
	g.asyncWG.Wait()
	if err := conn.Close(); err != nil {
		t.Fatal(err)
	}
	<-h.done
	children := g.orch.ListAllSubagents()
	if len(children) != 1 || g.runSnapshot(f.parent).GetStatus() != sessionlog.RunDone || g.lastSessionOutput(f.parent) != "Reviewed worker result" {
		t.Fatalf("%s: parent %v / %s, children %v", step, g.runSnapshot(f.parent), g.lastSessionOutput(f.parent), children)
	}
	child := children[0]
	if len(child.RequestRunIds) != index || child.RequestRunIds[index-1] != receipt.RunId {
		t.Fatalf("%s: expected originating run %s at index %d, got %v", step, receipt.RunId, index-1, child.RequestRunIds)
	}
	if g.sessionSnapshot(child.ChildSessionId).GetWorkspaceId() != f.parent {
		t.Fatalf("%s: worker changed workspace: %v", step, child)
	}
	direct := g.permissionFor(&peerConn{peer: peer}, &clefpb.SendPromptRequest{SessionId: child.ChildSessionId, ToolId: child.ToolId})
	if direct.mode == auth.AgentFull {
		t.Fatalf("%s: worker kept Full Access for an unrelated turn", step)
	}
	if child.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED || child.Permission != mode || child.ParentSessionId != f.parent || child.ToolId != "agy" || child.Output != "Worker finished "+step {
		t.Fatalf("worker failed round %s: %v, parent %s", step, child, g.lastSessionOutput(f.parent))
	}
	checkTreeApprovals(t, h, mode, child.RunId)
	assertCommandProof(t, requireProjectSnapshot(t, g, f.project).Dir, index)
	if _, ok := g.dispatchGrants.Load(receipt.RunId); ok || len(g.coordinationSnapshot().Pending) != 0 {
		t.Fatal("dispatch authority or work survived the completed turn")
	}
	return child
}

func TestProjectContinuityAcrossRestart(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires Unix sockets, make and Python")
	}
	f := restartFixture(t)
	installContinuityProviders(t, f.g)
	dir := requireProjectSnapshot(t, f.g, f.project).Dir
	if err := os.WriteFile(filepath.Join(dir, "Makefile"), []byte("docs-check:\n\t@echo checked >> proof.txt\n"), 0600); err != nil {
		t.Fatal(err)
	}
	revision := continuityMemory(t, f, "")
	first := assignContinuityWorker(t, f, "one", auth.AgentFull, 1)
	second := assignContinuityWorker(t, f, "two", auth.AgentFull, 2)
	if second.RequestRunIds[0] != first.RequestRunIds[0] || second.RequestRunIds[0] == second.RequestRunIds[1] {
		t.Fatalf("worker lost its original assignment: %v", second.RequestRunIds)
	}
	g := f.restart(t)
	if requireGuardianSnapshot(t, g).AgentModes["claude:"+f.parent] == auth.AgentFull {
		t.Fatal("restart restored Full Access")
	}
	restored := g.orch.ListAllSubagents()
	if len(restored) != 1 || restored[0].ChildSessionId != first.ChildSessionId || restored[0].RunId != second.RunId || !slices.Equal(restored[0].RequestRunIds, second.RequestRunIds) {
		t.Fatalf("lost worker: %v", restored)
	}
	continuityMemory(t, f, revision)
	third := assignContinuityWorker(t, f, "three", auth.AgentAuto, 3)
	if !slices.Equal(third.RequestRunIds[:2], second.RequestRunIds) {
		t.Fatalf("worker lost previous assignment links: %v", third.RequestRunIds)
	}
	if first.ChildSessionId == "" || first.ChildSessionId != third.ChildSessionId || first.RunId == second.RunId || second.RunId == third.RunId || first.RunId == third.RunId {
		t.Fatalf("worker identity or execution IDs: %v %v %v", first, second, third)
	}
}
