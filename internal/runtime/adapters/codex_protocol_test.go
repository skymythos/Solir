package adapters

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func TestCodexWorkerIsolationKeySeparatesWorkersAndDropSessionClearsThread(t *testing.T) {
	drv := newFakeDriver("codex_appserver")
	adapter := NewCodexAppServerAdapter(drv)
	defer func() {
		if err := adapter.Close(); err != nil {
			t.Errorf("close codex adapter: %v", err)
		}
	}()

	workDir := t.TempDir()
	_, err := adapter.RunTurn(context.Background(), TurnRequest{
		SessionID:          "sess-iso-1",
		RunID:              "run-1",
		ToolID:             "codex",
		BinaryPath:         "/bin/codex",
		WorkDir:            workDir,
		Prompt:             "quick turn 1",
		WorkerIsolationKey: "profile-a",
	}, nil)
	if err != nil {
		t.Fatalf("turn 1 failed: %v", err)
	}
	if !adapter.HasThread("sess-iso-1") {
		t.Fatal("expected cached thread for sess-iso-1")
	}

	_, err = adapter.RunTurn(context.Background(), TurnRequest{
		SessionID:          "sess-iso-2",
		RunID:              "run-2",
		ToolID:             "codex",
		BinaryPath:         "/bin/codex",
		WorkDir:            workDir,
		Prompt:             "quick turn 2",
		WorkerIsolationKey: "profile-b",
		ExtraArgs:          []string{"-c", "mcp_servers.solir_coordinator.command=\"solird\""},
	}, nil)
	if err != nil {
		t.Fatalf("turn 2 failed: %v", err)
	}
	if drv.prepareCount() != 2 {
		t.Fatalf("expected separate codex workers for distinct isolation keys, got %d prepares", drv.prepareCount())
	}
	lastArgs := strings.Join(drv.lastSpec().Args, " ")
	if !strings.Contains(lastArgs, "mcp_servers.solir_coordinator.command") {
		t.Fatalf("expected extra MCP config args forwarded to codex app-server, got %q", lastArgs)
	}

	adapter.DropSession("sess-iso-1")
	if adapter.HasThread("sess-iso-1") {
		t.Fatal("expected DropSession to remove cached thread mapping")
	}
}

func TestCodex0177ProtocolHelpersAndApprovalNormalization(t *testing.T) {
	items := buildCodexTurnInput("inspect image", []string{"/tmp/shot.png", "/tmp/notes.txt", "/tmp/ui.webp"})
	if len(items) != 3 || items[0].Type != "text" || items[1].Type != "localImage" || items[2].Path != "/tmp/ui.webp" {
		t.Fatalf("unexpected codex turn input items: %+v", items)
	}

	if got := resolveCodexSandboxMode("", true); got != "read-only" {
		t.Fatalf("expected read-only sandbox for ReadOnly mode, got %q", got)
	}
	if got := resolveCodexSandboxMode("", false); got != "danger-full-access" {
		t.Fatalf("expected danger-full-access inner sandbox inside outer Solir sandbox, got %q", got)
	}

	cases := map[string]string{
		"once":             "accept",
		"project":          "acceptForSession",
		"acceptForSession": "acceptForSession",
		"deny":             "decline",
		"cancel":           "cancel",
		"unknown":          "decline",
	}
	for raw, want := range cases {
		if got := normalizeCodexApprovalDecision(raw); got != want {
			t.Fatalf("normalizeCodexApprovalDecision(%q) = %q, want %q", raw, got, want)
		}
	}

	permPayload := buildCodexApprovalResponsePayload(codexPendingApproval{
		method:      "item/permissions/requestApproval",
		permissions: json.RawMessage(`{"network":{"enabled":true}}`),
	}, "project")
	permMap, ok := permPayload.(map[string]any)
	if !ok || permMap["scope"] != "session" {
		t.Fatalf("unexpected permissions approval response payload: %#v", permPayload)
	}

	var gotEvents []CanonicalEvent
	parsed, err := parseTurnRequest(TurnRequest{
		SessionID:  "s1",
		RunID:      "r1",
		ToolID:     "codex",
		BinaryPath: "/bin/codex",
		Prompt:     "hi",
	}, func(ev CanonicalEvent) {
		gotEvents = append(gotEvents, ev)
	})
	if err != nil {
		t.Fatal(err)
	}
	state := &codexTurnState{}
	turn := &codexActiveTurn{sessionID: "s1", threadID: "t1", approvals: make(map[string]codexPendingApproval)}

	if _, err := handleCodexEnvelope(jsonRPCEnvelope{
		Method: "item/reasoning/summaryTextDelta",
		Params: json.RawMessage(`{"itemId":"rs-1","delta":"Planning patch"}`),
	}, turn, &parsed, state); err != nil {
		t.Fatal(err)
	}
	if _, err := handleCodexEnvelope(jsonRPCEnvelope{
		Method: "turn/plan/updated",
		Params: json.RawMessage(`{"explanation":"Two steps","plan":[{"step":"Edit","status":"inProgress"}]}`),
	}, turn, &parsed, state); err != nil {
		t.Fatal(err)
	}
	if _, err := handleCodexEnvelope(jsonRPCEnvelope{
		Method: "thread/tokenUsage/updated",
		Params: json.RawMessage(`{"tokenUsage":{"modelContextWindow":258400,"last":{"inputTokens":500,"outputTokens":40,"cachedInputTokens":300,"cacheWriteInputTokens":20}}}`),
	}, turn, &parsed, state); err != nil {
		t.Fatal(err)
	}
	if len(gotEvents) != 2 || gotEvents[0].Kind != EventThinkingDelta || gotEvents[1].Kind != EventPlanUpdated {
		t.Fatalf("unexpected 0.177.1 events: %+v", gotEvents)
	}
	if state.contextWindow != 258400 || state.cacheWriteTokens != 20 || state.inputTokens != 500 {
		t.Fatalf("unexpected 0.177.1 token state: %+v", state)
	}
}

func TestCodexMessageDeltaPreservesTokenSpacesAndSeparatesItems(t *testing.T) {
	var deltas []string
	parsed, err := parseTurnRequest(TurnRequest{
		SessionID:  "s-space",
		RunID:      "r-space",
		ToolID:     "codex",
		BinaryPath: "/bin/codex",
		Prompt:     "hi",
	}, func(ev CanonicalEvent) {
		if ev.Kind == EventTextDelta {
			deltas = append(deltas, ev.Text)
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	state := &codexTurnState{}
	turn := &codexActiveTurn{sessionID: "s-space", threadID: "t-space", approvals: make(map[string]codexPendingApproval)}

	for _, payload := range []string{
		`{"itemId":"msg-1","delta":"Checking"}`,
		`{"itemId":"msg-1","delta":" the"}`,
		`{"itemId":"msg-1","delta":" files."}`,
		`{"itemId":"msg-2","delta":"Fixed"}`,
		`{"itemId":"msg-2","delta":" bug."}`,
	} {
		if _, err := handleCodexEnvelope(jsonRPCEnvelope{
			Method: "item/agentMessage/delta",
			Params: json.RawMessage(payload),
		}, turn, &parsed, state); err != nil {
			t.Fatal(err)
		}
	}

	want := "Checking the files.\n\nFixed bug."
	if got := state.text.String(); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	if joined := strings.Join(deltas, ""); joined != want {
		t.Fatalf("streamed deltas joined to %q, want %q", joined, want)
	}
}
