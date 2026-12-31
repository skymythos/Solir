package clef

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const delegationCoordinator = `import http.client, json, os, socket, sys

if "--version" in sys.argv:
    print("2.1.0")
    sys.exit()

def emit(**message):
    print(json.dumps(message), flush=True)

def dispatch(args, cli, title, task, write):
    def flag(name):
        return args[args.index(name) + 1]
    conn = http.client.HTTPConnection("localhost", timeout=6)
    conn.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    conn.sock.settimeout(6)
    conn.sock.connect(flag("--socket"))
    headers = {"Authorization":"Bearer " + os.environ["SOLIR_COORDINATOR_TOKEN"],
        "Content-Type":"application/json", "X-Solir-Project-Id":flag("--project-id"),
        "X-Solir-Session-Id":flag("--session-id")}
    body = {"id":cli, "name":"project_dispatch_thread", "input":{
        "title":title, "prompt":task, "cli":cli, "use_worktree":write}}
    emit(type="control_request", request_id="dispatch-"+cli, request={
        "subtype":"can_use_tool", "tool_name":"mcp__solir-coordinator__project_dispatch_thread",
        "input":body["input"]})
    result = json.loads(sys.stdin.readline())["response"]
    assert result["request_id"] == "dispatch-"+cli and result["response"]["behavior"] == "allow"
    assert result["response"]["updatedInput"] == body["input"]
    conn.request("POST", "/tool", json.dumps(body), headers)
    response = conn.getresponse()
    data = response.read()
    conn.close()
    assert response.status == 200, (response.status, data)

message = json.loads(sys.stdin.readline())
emit(type="system", subtype="init", session_id="coordinator")
result = "APPROVE"
if "Investigate and correct the greeting" in json.dumps(message) and "APPROVE" not in json.dumps(message):
    with open(os.path.join(os.environ["SOLIR_EPHEMERAL_RUN_DIR"], "mcp-config.json")) as config:
        args = json.load(config)["mcpServers"]["solir-coordinator"]["args"]
    dispatch(args, "codex", "Read", "Find the greeting", False)
    dispatch(args, "agy", "Edit", "Correct the greeting with make docs-check", True)
    result = "Dispatched"
emit(type="result", session_id="coordinator", result=result)
`

func TestRuntimeCommandDelegation(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires Unix sockets, make and Python")
	}
	for _, mode := range []string{auth.AgentAuto, auth.AgentFull} {
		t.Run(mode, func(t *testing.T) {
			env := permissionTreeWithCoordinator(t, "claude")
			installDelegationProviders(t, env)
			selectTreePermission(t, env, mode)
			var receipt clefpb.SendPromptResponse
			h := sendPermissionTree(t, env, mode, &receipt, make(chan struct{}))
			editRun := requireDelegatedCommand(t, env, mode, receipt.RunId)
			checkTreeApprovals(t, h, mode, editRun)
			t.Logf("%s: Claude Code dispatched Codex and Antigravity, %d approvals, one verified worktree command", mode, h.requestCount())
		})
	}
}

func installDelegationProviders(t *testing.T, env *waveTestEnv) {
	t.Helper()
	g := env.gw
	setupCodexBinaryAndAuth(t, g, true)
	for tool, program := range map[string]string{
		"claude": delegationCoordinator,
		"codex":  "read_only = True\n" + commandProtocol,
		"agy":    runtimeCommandProvider,
	} {
		if err := g.cfg.Tools.SetCustomPath(tool, writeWorktreeProvider(t, tool, program)); err != nil {
			t.Fatal(err)
		}
	}
	repo := env.project.Dir
	const makefile = "docs-check:\n\t@echo checked >> proof.txt\n\t@echo repaired > README.md\n"
	if err := os.WriteFile(filepath.Join(repo, "Makefile"), []byte(makefile), 0600); err != nil {
		t.Fatal(err)
	}
	runGitForTest(t, repo, "add", "Makefile")
	runGitForTest(t, repo, "commit", "-m", "test: add documentation check")
}

func requireDelegatedCommand(t *testing.T, env *waveTestEnv, mode, rootID string) string {
	t.Helper()
	g := env.gw
	children := g.orch.ListAllSubagents()
	if len(children) != 2 {
		t.Fatalf("expected two workers, got %v, parent %v / %s", children, g.runSnapshot(env.mainID), g.lastSessionOutput(env.mainID))
	}
	var editRun string
	want := map[string]bool{"codex": true, "agy": true}
	for _, child := range children {
		if !want[child.ToolId] || child.ParentSessionId != env.mainID || child.Permission != mode || child.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED {
			t.Fatalf("unexpected child %v / %s", child, g.lastSessionOutput(child.ChildSessionId))
		}
		delete(want, child.ToolId)
		if child.ToolId == "agy" {
			editRun = child.RunId
			session := g.sessionSnapshot(child.ChildSessionId)
			assertCommandProof(t, session.GetWorktreePath(), 1)
			commandScenario{mode: mode}.assertCommandReceipt(t, g.guardian, session, 1)
		}
	}
	proof := g.sessionSnapshot(env.mainID).GetVerifiedChange()
	if len(proof.GetSources()) != 1 || proof.Sources[0].RunId != editRun || proof.VerificationRunId != rootID || proof.Commit == "" {
		t.Fatalf("invalid verification receipt %v / %s", proof, g.lastSessionOutput(env.mainID))
	}
	requireLiveVerification(t, env, rootID, proof.Commit)
	assertCommandProof(t, env.project.Dir, 0)
	if content, err := os.ReadFile(filepath.Join(env.project.Dir, "README.md")); err != nil || string(content) != "hello\n" {
		t.Fatalf("original README changed: %q (%v)", content, err)
	}
	return editRun
}
