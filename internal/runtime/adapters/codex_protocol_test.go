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

	router := &Router{adapters: []StructuredAdapter{adapter}}
	next := &TurnRequest{SessionID: "sess-iso-1", ToolID: "codex", BinaryPath: "/bin/codex", WorkDir: workDir, WorkerIsolationKey: "profile-a"}
	if !router.CanResume(next) {
		t.Fatal("the original worker should resume its own thread")
	}
	next.WorkerIsolationKey = "profile-b"
	if router.CanResume(next) {
		t.Fatal("a different worker needs conversation history")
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
	if len(gotEvents) != 3 || gotEvents[0].Kind != EventThinkingDelta || gotEvents[1].Kind != EventPlanUpdated || gotEvents[2].Kind != EventUsageUpdated {
		t.Fatalf("unexpected 0.177.1 events: %+v", gotEvents)
	}
	if state.contextWindow != 258400 || state.cacheWriteTokens != 20 || state.inputTokens != 500 {
		t.Fatalf("unexpected 0.177.1 token state: %+v", state)
	}
	parsed.workDir = "/repo"
	handleCodexControlEnvelope(jsonRPCEnvelope{Method: "item/fileChange/requestApproval", Params: json.RawMessage(`{"itemId":"other"}`)}, turn, &parsed, state)
	handleCodexItemEvent("item/started", json.RawMessage(`{"item":{"id":"patch","type":"fileChange","changes":[{"path":"/repo/src/a.ts"},{"path":"/repo2/b.ts"}]}}`), &parsed, state)
	handleCodexControlEnvelope(jsonRPCEnvelope{Method: "item/fileChange/requestApproval", Params: json.RawMessage(`{"itemId":"patch","grantRoot":"/repo"}`)}, turn, &parsed, state)
	if gotEvents[3].Approval.Target != "file_change" || gotEvents[5].Approval.Target != "src/a.ts\n/repo2/b.ts\n/repo" {
		t.Fatal("file approvals lost scope")
	}

}

func TestCodexMessageDeltaPreservesTokenSpacesAndSeparatesItems(t *testing.T) {
	deltasByItem := make(map[string][]string)
	phasesByItem := make(map[string]string)
	parsed, err := parseTurnRequest(TurnRequest{
		SessionID:  "s-space",
		RunID:      "r-space",
		ToolID:     "codex",
		BinaryPath: "/bin/codex",
		Prompt:     "hi",
	}, func(ev CanonicalEvent) {
		if ev.Kind == EventTextDelta {
			deltasByItem[ev.BlockID] = append(deltasByItem[ev.BlockID], ev.Text)
			phasesByItem[ev.BlockID] = ev.Phase
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	state := &codexTurnState{}
	turn := &codexActiveTurn{sessionID: "s-space", threadID: "t-space", approvals: make(map[string]codexPendingApproval)}

	envelopes := []jsonRPCEnvelope{
		{Method: "item/started", Params: json.RawMessage(`{"item":{"id":"msg-1","type":"agentMessage","phase":"commentary"}}`)},
		{Method: "item/agentMessage/delta", Params: json.RawMessage(`{"itemId":"msg-1","delta":"Checking"}`)},
		{Method: "item/agentMessage/delta", Params: json.RawMessage(`{"itemId":"msg-1","delta":" the"}`)},
		{Method: "item/agentMessage/delta", Params: json.RawMessage(`{"itemId":"msg-1","delta":" files."}`)},
		{Method: "item/started", Params: json.RawMessage(`{"item":{"id":"msg-2","type":"agentMessage","phase":"final_answer"}}`)},
		{Method: "item/agentMessage/delta", Params: json.RawMessage(`{"itemId":"msg-2","delta":"Fixed"}`)},
		{Method: "item/agentMessage/delta", Params: json.RawMessage(`{"itemId":"msg-2","delta":" bug."}`)},
	}
	for _, env := range envelopes {
		if _, err := handleCodexEnvelope(env, turn, &parsed, state); err != nil {
			t.Fatal(err)
		}
	}

	want := "Checking the files.\n\nFixed bug."
	if got := state.text.String(); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	if strings.Join(deltasByItem["msg-1"], "") != "Checking the files." || phasesByItem["msg-1"] != "commentary" {
		t.Fatalf("unexpected msg-1 stream: deltas=%v phase=%q", deltasByItem["msg-1"], phasesByItem["msg-1"])
	}
	if strings.Join(deltasByItem["msg-2"], "") != "Fixed bug." || phasesByItem["msg-2"] != "final_answer" {
		t.Fatalf("unexpected msg-2 stream: deltas=%v phase=%q", deltasByItem["msg-2"], phasesByItem["msg-2"])
	}
}

func TestCodexItemLifecycleCommandActionsFileChangesAndCompaction(t *testing.T) {
	var events []CanonicalEvent
	parsed, err := parseTurnRequest(TurnRequest{
		SessionID:  "s-items",
		RunID:      "r-items",
		ToolID:     "codex",
		BinaryPath: "/bin/codex",
		Prompt:     "fix",
	}, func(ev CanonicalEvent) {
		events = append(events, ev)
	})
	if err != nil {
		t.Fatal(err)
	}
	state := &codexTurnState{}
	turn := &codexActiveTurn{sessionID: "s-items", threadID: "t-items", approvals: make(map[string]codexPendingApproval)}

	envelopes := []jsonRPCEnvelope{
		{
			Method: "item/started",
			Params: json.RawMessage(`{"item":{"id":"cmd-1","type":"commandExecution","command":"rg foo src/","cwd":"/repo","status":"inProgress","commandActions":[{"type":"search","query":"foo","path":"src/"}]}}`),
		},
		{
			Method: "item/commandExecution/outputDelta",
			Params: json.RawMessage(`{"itemId":"cmd-1","delta":"src/app.ts:42:foo\n"}`),
		},
		{
			Method: "item/completed",
			Params: json.RawMessage(`{"item":{"id":"cmd-1","type":"commandExecution","command":"rg foo src/","cwd":"/repo","status":"completed","exitCode":0,"durationMs":145,"aggregatedOutput":"src/app.ts:42:foo\n","commandActions":[{"type":"search","query":"foo","path":"src/"}]}}`),
		},
		{
			Method: "item/completed",
			Params: json.RawMessage(`{"item":{"id":"fc-1","type":"fileChange","status":"completed","changes":[{"path":"ledger.py","kind":{"type":"update"},"diff":"--- a/ledger.py\n+++ b/ledger.py\n@@ -1,2 +1,3 @@\n-old\n+new1\n+new2\n"}]}}`),
		},
		{
			Method: "item/completed",
			Params: json.RawMessage(`{"item":{"id":"cmp-1","type":"contextCompaction"}}`),
		},
	}
	for _, env := range envelopes {
		if _, err := handleCodexEnvelope(env, turn, &parsed, state); err != nil {
			t.Fatal(err)
		}
	}

	if len(events) != 5 {
		t.Fatalf("expected 5 events, got %d: %+v", len(events), events)
	}
	if events[0].Kind != EventToolCall || events[0].ToolKind != "search" || events[0].ToolStatus != "running" {
		t.Fatalf("unexpected tool start event: %+v", events[0])
	}
	if events[1].Kind != EventToolDelta || events[1].BlockID != "cmd-1" {
		t.Fatalf("unexpected tool delta event: %+v", events[1])
	}
	if events[2].Kind != EventToolCompleted || !events[2].HasExitCode || events[2].ExitCode != 0 || events[2].DurationMs != 145 {
		t.Fatalf("unexpected tool completed event: %+v", events[2])
	}
	if events[3].Kind != EventDiff || events[3].FilePath != "ledger.py" || events[3].AddedLines != 2 || events[3].DeletedLines != 1 || events[3].ToolKind != "edit" {
		t.Fatalf("unexpected fileChange diff event: %+v", events[3])
	}
	if events[4].Kind != EventCompaction {
		t.Fatalf("unexpected compaction event: %+v", events[4])
	}
}

func TestCodexUserInputRequestAndProposedPlan(t *testing.T) {
	var events []CanonicalEvent
	parsed, err := parseTurnRequest(TurnRequest{
		SessionID:         "s-ui",
		RunID:             "r-ui",
		ToolID:            "codex",
		BinaryPath:        "/bin/codex",
		Model:             "gpt-5.3-codex",
		CollaborationMode: "plan",
		Prompt:            "design feature",
	}, func(ev CanonicalEvent) {
		events = append(events, ev)
	})
	if err != nil {
		t.Fatal(err)
	}
	collab := buildCodexCollaborationMode(parsed.collaborationMode, parsed.model)
	if collab == nil || collab.Mode != "plan" || collab.Settings == nil || collab.Settings.Model != "gpt-5.3-codex" {
		t.Fatalf("unexpected collaborationMode: %+v", collab)
	}
	state := &codexTurnState{model: "gpt-5.3-codex"}
	turn := &codexActiveTurn{
		sessionID:  "s-ui",
		threadID:   "t-ui",
		approvals:  make(map[string]codexPendingApproval),
		userInputs: make(map[string]json.RawMessage),
	}

	if _, err := handleCodexEnvelope(jsonRPCEnvelope{
		ID:     json.RawMessage(`42`),
		Method: "item/tool/requestUserInput",
		Params: json.RawMessage(`{"requestId":"ui-1","questions":[{"id":"q1","header":"Auth","question":"Which auth mode?","isOther":true,"isSecret":false,"options":[{"label":"OAuth","description":"Recommended"}]}]}`),
	}, turn, &parsed, state); err != nil {
		t.Fatal(err)
	}
	if _, err := handleCodexEnvelope(jsonRPCEnvelope{
		Method: "item/completed",
		Params: json.RawMessage(`{"item":{"id":"plan-1","type":"plan","text":"1. Add schema\n2. Wire UI"}}`),
	}, turn, &parsed, state); err != nil {
		t.Fatal(err)
	}

	if len(events) != 2 || events[0].Kind != EventUserInputNeeded || events[1].Kind != EventPlanProposed {
		t.Fatalf("unexpected wave2 events: %+v", events)
	}
	if events[0].UserInput == nil || len(events[0].UserInput.Questions) != 1 || !events[0].UserInput.Questions[0].AllowOther {
		t.Fatalf("unexpected parsed user input: %+v", events[0].UserInput)
	}
	rpcID, ok := turn.popUserInput("ui-1")
	if !ok || string(rpcID) != "42" {
		t.Fatalf("expected recorded user input rpc id 42, got ok=%v id=%s", ok, string(rpcID))
	}
	payload := buildCodexUserInputResponsePayload(map[string][]string{"q1": {"OAuth"}})
	raw, err := json.Marshal(payload)
	if err != nil || !strings.Contains(string(raw), `"OAuth"`) {
		t.Fatalf("unexpected user input payload: %s (%v)", string(raw), err)
	}
}

func TestResolveCodexWireModelOmitsAutoAndDefault(t *testing.T) {
	if got := resolveCodexWireModel("auto"); got != "" {
		t.Fatalf("expected empty wire model for auto, got %q", got)
	}
	if got := resolveCodexWireModel("Default"); got != "" {
		t.Fatalf("expected empty wire model for Default, got %q", got)
	}
	if got := resolveCodexWireModel(" gpt-5.4 "); got != "gpt-5.4" {
		t.Fatalf("expected trimmed explicit model, got %q", got)
	}
}
