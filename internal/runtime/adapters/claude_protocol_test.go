package adapters

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"sync"
	"testing"
)

func TestClaudeControlProtocolApprovalsQuestionsPlanDiffAndResume(t *testing.T) {
	drv := newFakeDriver("claude_parity_control")
	adapter := NewClaudeAdapter(drv)
	defer func() {
		if err := adapter.Close(); err != nil {
			t.Errorf("close claude adapter: %v", err)
		}
	}()

	workDir := t.TempDir()
	approvalCh := make(chan ApprovalPrompt, 1)
	questionCh := make(chan UserInputPrompt, 1)
	var mu sync.Mutex
	var events []CanonicalEvent
	doneCh := make(chan error, 1)
	resCh := make(chan TurnResult, 1)

	go func() {
		res, err := adapter.RunTurn(context.Background(), TurnRequest{
			SessionID:         "sess-claude-parity",
			RunID:             "run-p1",
			ToolID:            "claude",
			BinaryPath:        "/usr/local/bin/claude",
			WorkDir:           workDir,
			Prompt:            "plan and patch gateway",
			CollaborationMode: "plan",
			ScrubFunc:         testSecretScrubber,
		}, func(ev CanonicalEvent) {
			mu.Lock()
			events = append(events, ev)
			mu.Unlock()
			if ev.Kind == EventApprovalNeeded && ev.Approval != nil {
				approvalCh <- *ev.Approval
			}
			if ev.Kind == EventUserInputNeeded && ev.UserInput != nil {
				questionCh <- *ev.UserInput
			}
		})
		resCh <- res
		doneCh <- err
	}()

	approval := <-approvalCh
	if approval.Kind != "command_execution" || !strings.Contains(approval.Target, "go test") {
		t.Fatalf("unexpected claude approval prompt: %+v", approval)
	}
	if err := adapter.RespondApproval("sess-claude-parity", approval.RequestID, "accept"); err != nil {
		t.Fatalf("RespondApproval failed: %v", err)
	}

	question := <-questionCh
	if len(question.Questions) != 1 || question.Questions[0].Header != "Auth Mode" {
		t.Fatalf("unexpected claude question prompt: %+v", question)
	}
	if err := adapter.RespondUserInput("sess-claude-parity", question.RequestID, map[string][]string{
		question.Questions[0].ID: {"TouchID"},
	}); err != nil {
		t.Fatalf("RespondUserInput failed: %v", err)
	}

	plan := <-approvalCh
	if plan.Kind != "exit_plan" {
		t.Fatalf("unexpected plan approval: %+v", plan)
	}
	if err := adapter.RespondApproval("sess-claude-parity", plan.RequestID, "accept"); err != nil {
		t.Fatal(err)
	}
	if err := <-doneCh; err != nil {
		t.Fatalf("claude parity turn failed: %v", err)
	}
	res := <-resCh
	assertClaudeParityTurn1(t, drv.lastSpec().Args, res, events)

	if !adapter.HasThread("sess-claude-parity") {
		t.Fatalf("expected HasThread true after session_id emitted")
	}

	if err := adapter.CompactThread(context.Background(), "sess-claude-parity"); !errors.Is(err, ErrCompactNotSupported) {
		t.Fatalf("expected compact to be unsupported, got %v", err)
	}

	res2, err := adapter.RunTurn(context.Background(), TurnRequest{
		SessionID:  "sess-claude-parity",
		RunID:      "run-p2",
		ToolID:     "claude",
		BinaryPath: "/usr/local/bin/claude",
		WorkDir:    workDir,
		Prompt:     "follow up turn",
	}, nil)
	if err != nil {
		t.Fatalf("claude resumed turn failed: %v", err)
	}
	joined2 := strings.Join(drv.lastSpec().Args, " ")
	if !strings.Contains(joined2, "--resume claude-sid-42") {
		t.Fatalf("expected --resume claude-sid-42 on turn 2, got args: %v", drv.lastSpec().Args)
	}
	if res2.Text != "RESUMED_OK" {
		t.Fatalf("expected RESUMED_OK, got %q", res2.Text)
	}

	adapter.DropSession("sess-claude-parity")
	if adapter.HasThread("sess-claude-parity") {
		t.Fatalf("expected HasThread false after DropSession")
	}
}

func TestClaudeApprovalKindNormalization(t *testing.T) {
	cases := map[string]string{
		"Read":         "workspace_read",
		"glob":         "workspace_read",
		"Grep":         "workspace_read",
		"LS":           "workspace_read",
		"view_file":    "workspace_read",
		"Edit":         "workspace_write",
		"Write":        "workspace_write",
		"NotebookEdit": "workspace_write",
		"file_change":  "workspace_write",
		"Bash":         "command_execution",
		"run_command":  "command_execution",
		"CustomMCP":    "tool_execution",
	}
	for toolName, want := range cases {
		if got := claudeApprovalKind(toolName); got != want {
			t.Fatalf("claudeApprovalKind(%q) = %q, want %q", toolName, got, want)
		}
	}
}

func assertClaudeParityTurn1(t *testing.T, args []string, res TurnResult, events []CanonicalEvent) {
	t.Helper()
	joined := strings.Join(args, " ")
	for _, want := range []string{
		"--include-partial-messages",
		"--permission-prompt-tool stdio",
		"--permission-mode plan",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("expected %q in claude args, got %v", want, args)
		}
	}
	if !strings.Contains(res.Text, "ANSWER=TouchID") {
		t.Fatalf("expected answered prompt confirmation in result, got %q", res.Text)
	}
	var sawDiff, sawPlan, sawUsage bool
	for _, ev := range events {
		if ev.Kind == EventDiff && ev.FilePath == "internal/clef/gateway.go" && ev.AddedLines == 2 && ev.DeletedLines == 1 {
			sawDiff = true
		}
		if ev.Kind == EventPlanProposed && strings.Contains(ev.Text, "Step 1: Verify") {
			sawPlan = true
		}
		if ev.Kind == EventUsageUpdated && ev.InputTokens == 320 {
			sawUsage = true
		}
	}
	if !sawDiff || !sawPlan || !sawUsage {
		t.Fatalf("missing parity events: diff=%v plan=%v usage=%v", sawDiff, sawPlan, sawUsage)
	}
}

func mockClaudeParityControl() {
	rawArgs := os.Getenv("SOLIR_MOCK_ARGS")
	if strings.Contains(rawArgs, "--resume") {
		writeMockLine(map[string]any{
			"type":       "system",
			"subtype":    "init",
			"session_id": "claude-sid-42",
			"model":      "claude-sonnet-4-6",
		})
		writeMockLine(map[string]any{
			"type":       "result",
			"session_id": "claude-sid-42",
			"result":     "RESUMED_OK",
			"usage":      map[string]any{"input_tokens": 20, "output_tokens": 5},
		})
		return
	}

	sc := bufio.NewScanner(os.Stdin)
	if !sc.Scan() {
		return
	}
	writeMockLine(map[string]any{
		"type":       "system",
		"subtype":    "init",
		"session_id": "claude-sid-42",
		"model":      "claude-sonnet-4-6",
	})
	writeMockLine(map[string]any{
		"type":       "control_request",
		"request_id": "ctrl-bash-1",
		"request": map[string]any{
			"subtype":   "can_use_tool",
			"tool_name": "Bash",
			"input":     map[string]any{"command": "go test ./..."},
		},
	})
	if !sc.Scan() {
		return
	}
	if !strings.Contains(sc.Text(), `"behavior":"allow"`) {
		os.Exit(3)
	}

	writeMockLine(map[string]any{
		"type":       "control_request",
		"request_id": "ctrl-ask-1",
		"request": map[string]any{
			"subtype":   "can_use_tool",
			"tool_name": "AskUserQuestion",
			"input": map[string]any{
				"questions": []map[string]any{
					{
						"header":   "Auth Mode",
						"question": "Which signer should we use?",
						"options": []map[string]any{
							{"label": "TouchID", "description": "Hardware key"},
							{"label": "Manual", "description": "Passphrase"},
						},
					},
				},
			},
		},
	})
	if !sc.Scan() {
		return
	}
	var askResp struct {
		Response struct {
			Response struct {
				UpdatedInput struct {
					Answers map[string]string `json:"answers"`
				} `json:"updatedInput"`
			} `json:"response"`
		} `json:"response"`
	}
	if err := json.Unmarshal([]byte(sc.Text()), &askResp); err != nil {
		os.Exit(4)
	}
	ans := askResp.Response.Response.UpdatedInput.Answers["Which signer should we use?"]

	writeMockLine(map[string]any{
		"type":       "control_request",
		"request_id": "ctrl-plan-1",
		"request": map[string]any{
			"subtype":   "can_use_tool",
			"tool_name": "ExitPlanMode",
			"input":     map[string]any{"plan": "Step 1: Verify gateway\nStep 2: Ship"},
		},
	})
	if !sc.Scan() {
		return
	}

	writeMockLine(map[string]any{
		"type": "assistant",
		"message": map[string]any{
			"model": "claude-sonnet-4-6",
			"usage": map[string]any{"input_tokens": 320, "output_tokens": 60},
			"content": []map[string]any{
				{
					"type": "tool_use",
					"id":   "tu-edit-1",
					"name": "Edit",
					"input": map[string]any{
						"file_path":  "internal/clef/gateway.go",
						"old_string": "oldLine()",
						"new_string": "newLineA()\nnewLineB()",
					},
				},
			},
		},
	})
	writeMockLine(map[string]any{
		"type": "user", "message": map[string]any{"content": []map[string]any{{"type": "tool_result", "tool_use_id": "tu-edit-1", "content": "updated"}}},
	})
	writeMockLine(map[string]any{
		"type":       "result",
		"session_id": "claude-sid-42",
		"result":     "ANSWER=" + ans,
		"usage":      map[string]any{"input_tokens": 320, "output_tokens": 60},
	})
}

func TestClaudeWriteRequiresConfirmedToolResult(t *testing.T) {
	for _, failed := range []bool{false, true} {
		var events []CanonicalEvent
		parsed := &parsedTurnRequest{scrub: func(s string) string { return s }, sink: func(e CanonicalEvent) { events = append(events, e) }}
		state := &claudeTurnState{pendingTools: map[string]claudePendingTool{}}
		handleClaudeToolUse(claudeContentBlock{ID: "change", Name: "Write", Input: json.RawMessage(`{"file_path":"a.ts","content":"text\n"}`)}, parsed, state)
		if len(events) != 1 || events[0].Kind != EventToolCall || events[0].ToolStatus != "proposed" || events[0].Text != "+text\n" {
			t.Fatal("unconfirmed write displayed a diff")
		}
		emitClaudeToolCompleted(claudeContentBlock{ToolUseID: "change", IsError: failed}, state.pendingTools["change"], parsed, state)
		if len(events) != 2 || events[1].BlockID != "change" {
			t.Fatal("tool result must replace its pending row")
		}
		if failed && (events[1].Kind != EventToolCompleted || !events[1].IsError) {
			t.Fatal("failed write must not report a change")
		}
		if !failed && (events[1].Kind != EventDiff || events[1].AddedLines != 1) {
			t.Fatal("unexpected diff or trailing empty line")
		}
	}
}

func TestClaudeThinkingDeltaIsNotRepeatedBySnapshot(t *testing.T) {
	var output strings.Builder
	parsed := &parsedTurnRequest{scrub: func(s string) string { return s }, sink: func(e CanonicalEvent) { output.WriteString(e.Text) }}
	state := &claudeTurnState{}
	for _, text := range []string{"Reviewing", "Testing"} {
		handleClaudeDelta(&claudeDelta{Type: "thinking_delta", Thinking: text}, parsed, state)
		handleClaudeAssistant(&claudeMessage{Content: []claudeContentBlock{{Type: "thinking", Thinking: text}}}, parsed, state)
	}
	if output.String() != "Reviewing\n\nTesting" {
		t.Fatal(output.String())
	}
}
