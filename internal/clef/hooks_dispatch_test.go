package clef

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

func installTrustedHookScript(
	t *testing.T,
	gw *Gateway,
	projectID, projDir, hookID, eventName, matcher, scriptBody string,
) {
	t.Helper()
	scriptPath := filepath.Join(projDir, hookID+".sh")
	if err := os.WriteFile(scriptPath, []byte("#!/bin/sh\n"+scriptBody+"\n"), 0o700); err != nil {
		t.Fatalf("write hook script: %v", err)
	}
	yamlPath := filepath.Join(projDir, "solir.yaml")
	existing, _ := os.ReadFile(yamlPath)
	entry := "  - id: " + hookID + "\n" +
		"    name: " + hookID + "\n" +
		"    event: " + eventName + "\n" +
		"    command: /bin/sh\n" +
		"    args:\n" +
		"      - " + scriptPath + "\n"
	if matcher != "" {
		entry += "    matcher: " + matcher + "\n"
	}
	content := string(existing)
	if !strings.Contains(content, "hooks:\n") {
		content = "hooks:\n" + entry
	} else {
		content += entry
	}
	if err := os.WriteFile(yamlPath, []byte(content), 0o600); err != nil {
		t.Fatalf("write solir.yaml: %v", err)
	}
	msg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_HOOKS_RELOAD, &clefpb.HooksReloadRequest{ProjectId: projectID})
	if err != nil {
		t.Fatalf("reload hooks: %v", err)
	}
	resp := msg.(*clefpb.HooksListResponse)
	for _, h := range resp.GetHooks() {
		if h.GetId() != hookID {
			continue
		}
		if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_TRUST_LEDGER_SET, &clefpb.TrustLedgerSetRequest{
			Id:            h.GetId(),
			Kind:          clefpb.TrustEntryKind_TRUST_ENTRY_KIND_LIFECYCLE_HOOK,
			SubjectPath:   h.GetSourcePath(),
			ContentSha256: h.GetContentSha256(),
			Trusted:       true,
		}); err != nil {
			t.Fatalf("trust hook %s: %v", hookID, err)
		}
		return
	}
	t.Fatalf("hook %s not found after reload", hookID)
}

func TestDispatchHookExecutesScrubbedPayloadAndBlocksExitCode2(t *testing.T) {
	gw, _, userHome := newStageCGateway(t)
	projDir := filepath.Join(userHome, "hook-repo")
	if err := os.MkdirAll(projDir, 0o700); err != nil {
		t.Fatal(err)
	}
	gw.stateMu.Lock()
	gw.projectsMeta["proj-h1"] = &clefpb.Project{Id: "proj-h1", Name: "Hooks", Dir: projDir}
	gw.stateMu.Unlock()

	gw.ApplyHostSecrets(map[string]string{"DEMO_TOKEN": "sk-super-secret-hook-value-999"}, nil)

	capturePath := filepath.Join(gw.cfg.Policy.Snapshot().RootPath, "profiles", "default", "home", "captured.json")
	installTrustedHookScript(
		t,
		gw,
		"proj-h1",
		projDir,
		"record-session-start",
		hooks.HookEventKindName(clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_START),
		"",
		"cat > \""+capturePath+"\"",
	)
	installTrustedHookScript(
		t,
		gw,
		"proj-h1",
		projDir,
		"block-prompt",
		hooks.HookEventKindName(clefpb.HookEventKind_HOOK_EVENT_KIND_USER_PROMPT_SUBMIT),
		"",
		"echo 'prompt policy denied' >&2; exit 2",
	)
	installTrustedHookScript(
		t,
		gw,
		"proj-h1",
		projDir,
		"block-compact",
		hooks.HookEventKindName(clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_COMPACT),
		"",
		"echo 'compact denied' >&2; exit 2",
	)
	installTrustedHookScript(
		t,
		gw,
		"proj-h1",
		projDir,
		"block-pre-model",
		hooks.HookEventKindName(clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_MODEL_REQUEST),
		"",
		"echo 'model request denied' >&2; exit 2",
	)
	installTrustedHookScript(
		t,
		gw,
		"proj-h1",
		projDir,
		"nonblock-post-model",
		hooks.HookEventKindName(clefpb.HookEventKind_HOOK_EVENT_KIND_POST_MODEL_REQUEST),
		"",
		"echo 'post warning' >&2; exit 2",
	)
	installTrustedHookScript(
		t,
		gw,
		"proj-h1",
		projDir,
		"block-perm",
		hooks.HookEventKindName(clefpb.HookEventKind_HOOK_EVENT_KIND_PERMISSION_REQUEST),
		"",
		"echo 'permission blocked by hook' >&2; exit 2",
	)

	blocked, reason := gw.dispatchHook(
		context.Background(),
		"proj-h1",
		"sess-h1",
		clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_START,
		"claude",
		map[string]any{"secret": "sk-super-secret-hook-value-999"},
	)
	if blocked || reason != "" {
		t.Fatalf("expected non-blockable sessionStart to proceed, got blocked=%v reason=%q", blocked, reason)
	}
	capturedBytes, err := os.ReadFile(capturePath)
	if err != nil {
		t.Fatalf("read captured hook stdin: %v", err)
	}
	if strings.Contains(string(capturedBytes), "sk-super-secret-hook-value-999") {
		t.Fatalf("expected hook payload to be scrubbed, got %q", string(capturedBytes))
	}
	var decoded map[string]any
	if err := json.Unmarshal(capturedBytes, &decoded); err != nil {
		t.Fatalf("decode captured payload: %v", err)
	}
	if decoded["event"] != "sessionStart" || decoded["projectId"] != "proj-h1" {
		t.Fatalf("unexpected hook payload metadata: %+v", decoded)
	}

	sessMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		ProjectId: "proj-h1",
		Title:     "Hook Session",
		ToolId:    "claude",
	})
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	sess := sessMsg.(*clefpb.Session)

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: sess.GetId(),
		ToolId:    "claude",
		Prompt:    "blocked prompt",
	}); err == nil || !strings.Contains(err.Error(), "prompt policy denied") {
		t.Fatalf("expected USER_PROMPT_SUBMIT exit 2 to block send, got err=%v", err)
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_COMPACT, &clefpb.CompactSessionRequest{
		SessionId: sess.GetId(), ExpectedToolId: "claude", ExpectedRevision: requireSessionSnapshot(t, gw, sess.Id).Revision,
	}); err == nil || !strings.Contains(err.Error(), "compact denied") {
		t.Fatalf("expected PRE_COMPACT exit 2 to block compact, got err=%v", err)
	}

	turnErr := gw.executeAgentTurn(context.Background(), nil, "run-pre-block", &clefpb.SendPromptRequest{
		SessionId: sess.GetId(),
		ToolId:    "claude",
		Prompt:    "hello",
	})
	if turnErr == nil || !strings.Contains(turnErr.Error(), "model request denied") {
		t.Fatalf("expected PRE_MODEL_REQUEST exit 2 to block turn, got err=%v", turnErr)
	}

	postBlocked, _ := gw.dispatchHook(
		context.Background(),
		"proj-h1",
		sess.GetId(),
		clefpb.HookEventKind_HOOK_EVENT_KIND_POST_MODEL_REQUEST,
		"claude",
		map[string]any{"status": "done"},
	)
	if postBlocked {
		t.Fatalf("expected POST_MODEL_REQUEST exit 2 not to block")
	}

	if _, _, apErr := gw.RequestApproval(context.Background(), nil, &clefpb.ApprovalRequest{
		ApprovalId:     "ap-hook-block",
		ProjectId:      "proj-h1",
		SessionId:      sess.GetId(),
		TargetResource: "deploy prod",
	}); apErr == nil || !strings.Contains(apErr.Error(), "permission blocked by hook") {
		t.Fatalf("expected PERMISSION_REQUEST exit 2 to block approval, got err=%v", apErr)
	}

	bridge := newStructuredStreamBridge(gw, context.Background(), nil, sess.GetId(), "proj-h1", "run-codex-1", "codex", "", "blk-1")
	bindApprovalFixture(t, bridge)
	decision := bridge.resolveRuntimeApproval(adapters.ApprovalPrompt{
		RequestID:   "req-1",
		Kind:        "command_execution",
		Target:      "rm -rf /tmp/foo",
		ImpactScope: "delete files",
	})
	if decision != "decline" {
		t.Fatalf("expected codex approval blocked by PERMISSION_REQUEST hook to return decline, got %q", decision)
	}
}

func TestDispatchHookCoordinatorPreToolUseBlocks(t *testing.T) {
	gw, _, userHome := newStageCGateway(t)
	projDir := filepath.Join(userHome, "coord-hook-repo")
	if err := os.MkdirAll(projDir, 0o700); err != nil {
		t.Fatal(err)
	}
	gw.stateMu.Lock()
	gw.projectsMeta["proj-c1"] = &clefpb.Project{
		Id:            "proj-c1",
		Name:          "CoordProj",
		Dir:           projDir,
		MainSessionId: "sess-main-c1",
	}
	gw.sessionsMeta["sess-main-c1"] = &clefpb.Session{
		Id:        "sess-main-c1",
		ProjectId: "proj-c1",
		Title:     "Main",
		ToolId:    "claude",
	}
	gw.stateMu.Unlock()

	installTrustedHookScript(
		t,
		gw,
		"proj-c1",
		projDir,
		"block-coord-tool",
		hooks.HookEventKindName(clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE),
		"project_list_threads",
		"echo 'coord tool denied' >&2; exit 2",
	)

	_, err := gw.executeCoordinatorTool(
		context.Background(),
		"proj-c1",
		"sess-main-c1",
		"project_list_threads",
		json.RawMessage(`{}`),
	)
	if err == nil || !strings.Contains(err.Error(), "coord tool denied") {
		t.Fatalf("expected PRE_TOOL_USE exit 2 to block coordinator tool, got err=%v", err)
	}

	if gw.trustLedger == nil {
		t.Fatal("expected trust ledger initialized")
	}
	if len(gw.trustLedger.List()) == 0 {
		t.Fatal("expected trusted hook recorded in ledger")
	}
	_ = auth.TrustKindLifecycleHook
}

func TestDispatchHookStreamBridgeEventsAndPermissionDeduplication(t *testing.T) {
	gw, _, userHome := newStageCGateway(t)
	projDir := filepath.Join(userHome, "bridge-hook-repo")
	if err := os.MkdirAll(projDir, 0o700); err != nil {
		t.Fatal(err)
	}
	gw.stateMu.Lock()
	gw.projectsMeta["proj-b1"] = &clefpb.Project{Id: "proj-b1", Name: "BridgeProj", Dir: projDir}
	gw.stateMu.Unlock()

	logFile := filepath.Join(gw.cfg.Policy.Snapshot().RootPath, "profiles", "default", "home", "events.log")
	for _, ev := range []clefpb.HookEventKind{
		clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE,
		clefpb.HookEventKind_HOOK_EVENT_KIND_POST_TOOL_USE,
		clefpb.HookEventKind_HOOK_EVENT_KIND_POST_COMPACT,
		clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_START,
		clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_STOP,
		clefpb.HookEventKind_HOOK_EVENT_KIND_PERMISSION_REQUEST,
	} {
		evName := hooks.HookEventKindName(ev)
		installTrustedHookScript(
			t,
			gw,
			"proj-b1",
			projDir,
			"log-"+evName,
			evName,
			"",
			"echo "+evName+" >> \""+logFile+"\"",
		)
	}

	bridge := newStructuredStreamBridge(gw, context.Background(), nil, "sess-b1", "proj-b1", "run-b1", "codex", "gpt-5.3-codex", "blk-b1")
	bridge.handleEvent(adapters.CanonicalEvent{
		Kind:     adapters.EventToolCall,
		BlockID:  "tool-1",
		Title:    "shell",
		ToolKind: "bash",
		Command:  "ls",
	})
	bridge.handleEvent(adapters.CanonicalEvent{
		Kind:       adapters.EventToolCompleted,
		BlockID:    "tool-1",
		Title:      "shell",
		ToolKind:   "bash",
		ToolStatus: "completed",
		DurationMs: 12,
	})
	bridge.handleEvent(adapters.CanonicalEvent{
		Kind:  adapters.EventCompaction,
		Title: "Compacted",
	})
	bridge.handleEvent(adapters.CanonicalEvent{
		Kind: adapters.EventSubagentUpdated,
		Subagent: &adapters.SubagentEvent{
			ID:     "sub-1",
			Role:   "research",
			ToolID: "codex",
			Status: "running",
		},
	})
	bridge.handleEvent(adapters.CanonicalEvent{
		Kind: adapters.EventSubagentUpdated,
		Subagent: &adapters.SubagentEvent{
			ID:     "sub-1",
			Role:   "research",
			ToolID: "codex",
			Status: "completed",
		},
	})
	bridge.handleEvent(adapters.CanonicalEvent{
		Kind:             adapters.EventUsageUpdated,
		InputTokens:      100,
		CacheReadTokens:  40,
		CacheWriteTokens: 25,
		OutputTokens:     50,
		CostUSD:          0.009,
	})

	bindApprovalFixture(t, bridge)
	_ = bridge.resolveRuntimeApproval(adapters.ApprovalPrompt{
		RequestID:   "perm-dedup-1",
		Kind:        "command_execution",
		Target:      "echo hi",
		ImpactScope: "run echo",
	})

	rawLog, err := os.ReadFile(logFile)
	if err != nil {
		t.Fatalf("read events log: %v", err)
	}
	lines := strings.Fields(string(rawLog))
	counts := make(map[string]int, len(lines))
	for _, line := range lines {
		counts[line]++
	}
	for _, want := range []string{"preToolUse", "postToolUse", "postCompact", "subagentStart", "subagentStop", "permissionRequest"} {
		if counts[want] != 1 {
			t.Fatalf("expected event %q fired exactly once, got %d (all=%v)", want, counts[want], counts)
		}
	}
}
