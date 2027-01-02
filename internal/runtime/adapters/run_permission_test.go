package adapters

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

func TestRunPermissionNativePolicies(t *testing.T) {
	for _, id := range []string{"", "gemini", "agy ", "Codex", "qwen"} {
		turn := TurnRequest{ToolID: id, PermissionMode: "existing"}
		RunPermission{Mode: "full"}.Configure(&turn, "standard", WorkspaceScope{Mode: "write"})
		if SupportsRunPermission(id) || turn.PermissionMode != "standard" || turn.ApprovalPolicy != "on-request" {
			t.Fatalf("unexpected permission mapping for %q", id)
		}
	}
	for _, test := range []struct {
		tool, mode, permission, policy, sandbox string
	}{
		{"codex", "full", "full", "untrusted", "workspace-write"},
		{"codex", "auto", "auto", "untrusted", "workspace-write"},
		{"codex", "ask", "strict", "untrusted", "read-only"},
		{"codex", "invalid", "strict", "untrusted", "read-only"},
		{"claude", "full", "full", "on-request", ""},
		{"claude", "auto", "auto", "on-request", ""},
		{"claude", "ask", "strict", "untrusted", ""},
		{"agy", "full", "full", "on-request", ""},
		{"agy", "auto", "auto", "on-request", ""},
		{"agy", "ask", "strict", "untrusted", ""},
	} {
		turn := TurnRequest{ToolID: test.tool, SessionID: "s", BinaryPath: "provider", Prompt: "check docs", ApprovalPolicy: "never", SandboxMode: "danger-full-access"}
		RunPermission{Mode: test.mode}.Configure(&turn, "standard", WorkspaceScope{Mode: "write"})
		parsed, err := parseTurnRequest(turn, nil)
		if err != nil || parsed.permissionMode != test.permission || parsed.approvalPolicy != test.policy || parsed.sandboxMode != test.sandbox || parsed.readOnly {
			t.Fatalf("%s/%s got %s, %s, %s, read-only %v, error %v", test.tool, test.mode, parsed.permissionMode, parsed.approvalPolicy, parsed.sandboxMode, parsed.readOnly, err)
		}
		if test.tool == "claude" && claudePermissionModeArg(&parsed) != "default" {
			t.Fatal("Claude bypassed host permission callbacks")
		}
		if test.tool == "agy" && resolveACPTargetMode(&parsed, "auto", []string{"auto", "default"}) != "default" {
			t.Fatal("Antigravity enabled native auto approval")
		}
	}
}

func TestRunPermissionBounds(t *testing.T) {
	for _, id := range []string{"codex", "claude", "agy"} {
		for _, bound := range []string{"plan", "readonly", "external", "discussion"} {
			turn := TurnRequest{ToolID: id, ReadOnly: bound == "readonly", SandboxMode: "danger-full-access", ApprovalPolicy: "never"}
			turn.ExecSpecBase.ReadOnlyWorkDir = bound == "external"
			if bound == "plan" {
				turn.CollaborationMode = "plan"
			}
			scope := WorkspaceScope{Mode: "write"}
			if bound == "discussion" {
				scope.Mode = "discuss"
			}
			RunPermission{Mode: "full"}.Configure(&turn, "standard", scope)
			if !turn.ReadOnly || !turn.ExecSpecBase.ReadOnlyWorkDir || turn.PermissionMode != "standard" || resolveCodexSandboxMode(turn.SandboxMode, turn.ReadOnly) != "read-only" || turn.ApprovalPolicy == "never" {
				t.Fatalf("%s widened %s", id, bound)
			}
		}
	}
	for _, mode := range []string{"auto", "acceptEdits", "yolo", "unknown"} {
		meta := acpSessionMeta{toolID: "agy", currentMode: mode}
		if meta.confirmTurnOptions(&parsedTurnRequest{permissionMode: "full"}, "") == nil {
			t.Fatalf("accepted an uncontrolled ACP mode %s", mode)
		}
	}
}

func TestRunPermissionStructuredCommands(t *testing.T) {
	for _, test := range []struct {
		input    string
		verified bool
	}{
		{`{"command":"make docs-check"}`, true},
		{`{"target":"make docs-check","query":"make docs-check"}`, false},
		{`{"command":"make docs-check","cwd":"/outside"}`, false},
		{`{"command":"echo sk-secret-1234"}`, false},
		{`{"command":"make docs-check\n"}`, false},
	} {
		var prompt *ApprovalPrompt
		parsed := parsedTurnRequest{workDir: "/workspace", scrub: testSecretScrubber, sink: func(ev CanonicalEvent) { prompt = ev.Approval }}
		id := json.RawMessage("42")
		turn := codexActiveTurn{approvals: map[string]codexPendingApproval{}}
		env := agentio.Envelope{ID: id, Method: codexItemCommandExecutionRequestApproval, Params: json.RawMessage(test.input)}
		handleCodexApprovalRequest(env, &turn, &parsed, &codexTurnState{})
		assertCommandPermission(t, "codex", prompt, test.verified)
		prompt = nil
		rec := claudeNDJSONRecord{RequestID: "42", Request: &claudeControlRequestBody{Subtype: "can_use_tool", ToolName: "Bash", Input: json.RawMessage(test.input)}}
		handleClaudeControlRequest(rec, &parsed, &activeClaudeSession{})
		assertCommandPermission(t, "claude", prompt, test.verified)
		c := newACPInteraction("agy")
		c.parsed.workDir = parsed.workDir
		ev := c.request(t, "session/request_permission", `{"sessionId":"live","toolCall":{"toolCallId":"t","title":"Run tests","kind":"execute","rawInput":`+test.input+`},"options":[{"optionId":"yes","kind":"allow_once"}]}`)
		assertCommandPermission(t, "agy", ev.Approval, test.verified)
	}
}

func assertCommandPermission(t *testing.T, tool string, prompt *ApprovalPrompt, verified bool) {
	t.Helper()
	if prompt == nil || prompt.VerifiedCommand != verified || verified && prompt.Target != "make docs-check" {
		t.Fatalf("%s expected verified %v, got %+v", tool, verified, prompt)
	}
}

func TestRunPermissionAntigravityOnceOnly(t *testing.T) {
	for _, test := range []struct {
		options, decision, result string
		verified                  bool
	}{
		{`[{"optionId":"always","kind":"allow_always"}]`, "accept", `{"outcome":{"outcome":"cancelled"}}`, false},
		{`[{"optionId":"always","kind":"allow_always"},{"optionId":"once","kind":"allow_once"}]`, "acceptForSession", `{"outcome":{"outcome":"selected","optionId":"once"}}`, true},
		{`[{"optionId":"yes","kind":"allow_once"},{"optionId":"no","kind":"reject_once"}]`, "decline", `{"outcome":{"outcome":"selected","optionId":"no"}}`, true},
	} {
		c := newACPInteraction("agy")
		c.parsed.workDir = "/workspace"
		ev := c.request(t, "session/request_permission", `{"sessionId":"live","toolCall":{"toolCallId":"t","title":"Run tests","kind":"execute","rawInput":{"CommandLine":"make docs-check","Cwd":"/workspace"}},"options":`+test.options+`}`)
		assertCommandPermission(t, "agy", ev.Approval, test.verified)
		if err := c.pool.RespondApproval("s", ev.Approval.RequestID, test.decision); err != nil {
			t.Fatal(err)
		}
		c.result(t, test.result)
	}
}

func TestRunPermissionUsesStructuredPaths(t *testing.T) {
	parsed := parsedTurnRequest{toolID: "agy", scrub: testSecretScrubber}
	req := acpPermissionParams{ToolCall: &acpPermToolCall{Kind: "edit", Title: "/work/docs"}, Scope: "/work/docs", Options: []acpPermOption{{OptionID: "yes", Kind: "allow_once"}}}
	state := acpTurnState{}
	if parsed.acpPermissionPrompt(req, &state).VerifiedPath != "" {
		t.Fatal("accepted a display scope without a structured path")
	}
	req.ToolCall.Locations = []acpPermLocation{{Path: "/work/docs"}}
	if parsed.acpPermissionPrompt(req, &state).VerifiedPath != "/work/docs" {
		t.Fatal("missing structured path")
	}
	req.ToolCall.RawInput = json.RawMessage(`{"path":"/other/docs"}`)
	if parsed.acpPermissionPrompt(req, &state).VerifiedPath != "" {
		t.Fatal("allowed conflicting structured paths")
	}
	if parsed.claudePermissionPath(map[string]any{"query": "docs"}) != "" || parsed.claudePermissionPath(map[string]any{"file_path": "docs"}) != "docs" {
		t.Fatal("invalid Claude path mapping")
	}
}

func TestRunPermissionCodexCommandKind(t *testing.T) {
	parsed := parsedTurnRequest{workDir: "/worktree", scrub: identityScrub}
	for _, test := range []struct {
		input    string
		verified bool
	}{
		{`{"kind":"command","command":"make docs-check","cwd":"/worktree"}`, true},
		{`{"kind":"command_execution","command":"make docs-check"}`, true},
		{`{"kind":"command","command":"make docs-check","cwd":"/worktree","approvalId":null,"reason":null,"networkApprovalContext":null}`, true},
		{`{"kind":"command","command":"make docs-check","permissions":null,"additionalPermissions":null,"networkApprovalContext":null}`, true},
		{`{"kind":"network","command":"make docs-check"}`, false},
		{`{"kind":"command","command":"make docs-check","additionalPermissions":{"fileSystem":{}}}`, false},
		{`{"kind":"command","command":"make docs-check","networkApprovalContext":{}}`, false},
		{`{"kind":"command","command":"make docs-check","grantRoot":"/other"}`, false},
		{`{"kind":"command","command":"make docs-check","permissions":{}}`, false},
	} {
		var in codexApprovalParams
		if err := json.Unmarshal([]byte(test.input), &in); err != nil {
			t.Fatal(err)
		}
		if parsed.verifiesCodexCommand(commandExecution, &in) != test.verified || parsed.verifiesCodexCommand("permissions", &in) {
			t.Errorf("wrong authority for %s", test.input)
		}
	}
	payload := buildCodexPermissionsPayload(json.RawMessage("null"), "accept")
	perms, ok := payload["permissions"].(map[string]any)
	if !ok || len(perms) != 0 {
		t.Fatalf("expected empty permissions map for null payload, got %#v", payload["permissions"])
	}
}

func TestBackgroundAssetRuntime(t *testing.T) {
	for host, want := range map[string]string{
		"files.openai.com":                            "",
		"sdmntpreastus3.oaiusercontent.com":           "codex",
		"sdmntprwestus2.oaiusercontent.com":           "codex",
		"lh3.googleusercontent.com":                   "agy",
		"lh3.googleusercontent.com.other.test":        "",
		"files.openai.com.evil.test":                  "",
		"sub.files.openai.com":                        "",
		"files.openai.com:443":                        "",
		"api.openai.com":                              "",
		"oaiusercontent.com":                          "",
		"sdmntpr.oaiusercontent.com":                  "",
		"files.oaiusercontent.com":                    "",
		"sub.sdmntpreastus3.oaiusercontent.com":       "",
		"sdmntpreastus3.oaiusercontent.com.evil.test": "",
	} {
		if got := BackgroundAssetRuntime(host); got != want {
			t.Errorf("asset runtime for %q = %q, want %q", host, got, want)
		}
	}
}

func TestRunPermissionDelegatedClaudeTools(t *testing.T) {
	tree := t.TempDir()
	for _, test := range []struct {
		name, mode, host string
		allowed          bool
	}{
		{"auto", "auto", "standard", true}, {"full", "full", "standard", true},
		{"strict", "full", "strict", false}, {"ask", "ask", "standard", false}, {"unknown", "invalid", "standard", false},
		{"unbound", "full", "standard", false}, {"mismatch", "full", "standard", false}, {"original", "auto", "standard", false},
		{"relative", "full", "standard", false}, {"readonly", "auto", "standard", false}, {"sandbox", "full", "standard", false}, {"plan", "full", "standard", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			p := RunPermission{Mode: test.mode, Target: "bound"}
			scope := WorkspaceScope{Mode: "write", BatchEdit: true, DelegatedWorktree: tree}
			turn := TurnRequest{ToolID: "claude", WorkDir: tree, ExtraArgs: []string{"--verbose"}}
			switch test.name {
			case "unbound":
				p.Target = ""
			case "mismatch":
				turn.WorkDir = t.TempDir()
			case "original":
				scope.DelegatedWorktree = ""
			case "relative":
				turn.WorkDir, scope.DelegatedWorktree = "relative", "relative"
			case "readonly":
				turn.ReadOnly = true
			case "sandbox":
				turn.ExecSpecBase.ReadOnlyWorkDir = true
			case "plan":
				turn.CollaborationMode = "plan"
			}
			p.Configure(&turn, test.host, scope)
			expected := "Read,Glob,Grep,Edit,Write"
			if test.allowed {
				expected += ",Bash"
			}
			if !slices.Equal(turn.ExtraArgs, []string{"--verbose", "--tools", expected}) || turn.ApprovalPolicy == "never" {
				t.Fatalf("unexpected CLI policy: %v %s", turn.ExtraArgs, turn.ApprovalPolicy)
			}
		})
	}
}
