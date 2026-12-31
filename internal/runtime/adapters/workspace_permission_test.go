package adapters

import (
	"encoding/json"
	"testing"
)

func TestWritableWorkspaceMode(t *testing.T) {
	for mode, writable := range map[string]bool{
		"workspace": true, "write": true, "coordinate": false, "read": false, "propose": false, "": false, "Workspace": false,
	} {
		if WritableWorkspaceMode(mode) != writable {
			t.Fatal(mode)
		}
	}
}

func workspaceTestTurn(tool, dir string) TurnRequest {
	bound := boundDispatcher(tool)
	return TurnRequest{
		SessionID: bound.sessionID, ToolID: tool, BinaryPath: "agent", Prompt: "Review", WorkDir: dir,
		ExecSpecBase: bound.execSpecBase, MCPServers: bound.mcpServers,
	}
}

func workspaceDispatchPrompt(t *testing.T, parsed *parsedTurnRequest) ApprovalPrompt {
	t.Helper()
	switch parsed.toolID {
	case "codex":
		return *recordCodexDispatch(t, parsed, "solir_coordinator", "project_dispatch_thread", "Review")
	case "claude":
		args := map[string]any{"cli": "codex", "prompt": "Review"}
		return ApprovalPrompt{Kind: "tool_execution", Target: claudeDispatchTool, CoordinatorProject: parsed.claudeDispatchProject(claudeDispatchTool, args)}
	default:
		raw := json.RawMessage(`{"ServerName":"solir-coordinator","ToolName":"project_dispatch_thread","Arguments":{"cli":"claude","prompt":"Review"}}`)
		call := &acpPermToolCall{Kind: "execute", Name: "call_mcp_tool", RawInput: raw, Args: raw}
		return ApprovalPrompt{Kind: "execute", Target: "dispatch", CoordinatorProject: parsed.acpDispatchProject(call)}
	}
}

func TestWorkspaceCoordinatorAndDelegatedWrite(t *testing.T) {
	for _, tool := range PermissionRuntimes() {
		for _, mode := range []string{"auto", "full"} {
			t.Run(tool+"/"+mode, func(t *testing.T) {
				permission := RunPermission{Mode: mode, Target: "root", Revision: 2}
				turn := workspaceTestTurn(tool, t.TempDir())
				root, child := turn, turn
				permission.Configure(&root, "standard", WorkspaceScope{Mode: "workspace"})
				permission.Configure(&child, "standard", WorkspaceScope{Mode: "write"})
				permission.ScopeWorker(&root)
				permission.ScopeWorker(&child)
				if root.WorkerIsolationKey == child.WorkerIsolationKey {
					t.Fatal("coordinator shared a writable worker")
				}
				checkWorkspaceRole(t, root, mode, "workspace")
				checkWorkspaceRole(t, child, mode, "write")
			})
		}
	}
}

func checkWorkspaceRole(t *testing.T, turn TurnRequest, mode, role string) {
	t.Helper()
	p, err := parseTurnRequest(turn, nil)
	if err != nil || p.readOnly || p.permissionMode != mode || p.execSpecBase.ReadOnlyWorkDir || p.approvalPolicy == "never" {
		t.Fatalf("invalid %s configuration: %v", role, err)
	}
	if p.toolID == "codex" && (p.sandboxMode != "workspace-write" || p.approvalPolicy != "untrusted") {
		t.Fatal("nested sandbox changed")
	}
	if p.toolID == "claude" && (claudePermissionModeArg(&p) != "default" || len(turn.ExtraArgs) != 0) {
		t.Fatal("unexpected Claude tool restriction or bypass")
	}
	scope := PermissionScope{ToolID: p.toolID, Mode: mode, WorkDir: p.workDir, WorkspaceMode: role, Local: true, DispatchGranted: true}
	cmd := ApprovalPrompt{Kind: "command_execution", Target: "make docs-check", VerifiedCommand: true}
	assertScopedDecision(t, scope, cmd, mode == "full")
	prompt := workspaceDispatchPrompt(t, &p)
	if (prompt.CoordinatorProject == "pid") != (role == "workspace") {
		t.Fatal("incorrect role-specific coordinator binding")
	}
	assertScopedDecision(t, scope, prompt, role == "workspace")
	scope.DispatchGranted = false
	assertScopedDecision(t, scope, prompt, false)
	scope.DispatchGranted = true
	scope.WorkspaceMode = "write"
	assertScopedDecision(t, scope, prompt, false)
	p.workDir = t.TempDir()
	if p.coordinatorProject() != "" {
		t.Fatal("coordinator retained after directory change")
	}
}

func TestWorkspaceCoordinatorRejectsUnboundOrStrict(t *testing.T) {
	turn := workspaceTestTurn("claude", t.TempDir())
	for _, test := range []struct{ mode, target, host string }{
		{"full", "", "standard"}, {"auto", "root", "strict"}, {"ask", "root", "standard"},
	} {
		request := turn
		RunPermission{Mode: test.mode, Target: test.target}.Configure(&request, test.host, WorkspaceScope{Mode: "workspace"})
		p, err := parseTurnRequest(request, nil)
		if err != nil || p.coordinatorProject() != "" {
			t.Fatalf("unexpected coordinator: %+v %v", test, err)
		}
	}
}
