package adapters

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/isolation"
)

func TestAgyACPProtocolFullParityWireFixes(t *testing.T) {
	drv := &fakeSandboxDriver{mode: "agy_acp_full"}
	router := NewRouter(drv)
	defer func() {
		if err := router.Close(); err != nil {
			t.Errorf("close router: %v", err)
		}
	}()

	if router.TierForTool("agy") != TierStructured {
		t.Fatalf("expected agy to route through ACPPool as TierStructured")
	}

	var mu sync.Mutex
	var events []CanonicalEvent
	approvalReplied := make(chan error, 1)
	elicitReplied := make(chan error, 1)

	workDir := t.TempDir()
	res, err := router.RunTurn(context.Background(), TurnRequest{
		SessionID:          "sess-agy-1",
		RunID:              "run-agy-1",
		ToolID:             "agy",
		BinaryPath:         "/usr/local/bin/agy",
		WorkDir:            workDir,
		Prompt:             "fix bug",
		Model:              "gemini-4-neon",
		Effort:             "xhigh",
		CollaborationMode:  "plan",
		PermissionMode:     "standard",
		SystemPrompt:       "Keep functions short.",
		WorkerIsolationKey: "iso-key-1",
		MCPServers: []isolation.MCPServerSpec{{
			Name:    "solir-coordinator",
			Command: "/bin/solird",
			Args:    []string{"mcp"},
			EnvVars: []string{"SOLIR_COORDINATOR_TOKEN"},
		}},
		Env: map[string]string{
			"SOLIR_COORDINATOR_TOKEN": "tok-123",
		},
		ScrubFunc: testSecretScrubber,
	}, func(ev CanonicalEvent) {
		mu.Lock()
		events = append(events, ev)
		mu.Unlock()
		if ev.Kind == EventApprovalNeeded && ev.Approval != nil {
			go func(reqID string) {
				approvalReplied <- router.RespondApproval("sess-agy-1", reqID, "accept")
			}(ev.Approval.RequestID)
		}
		if ev.Kind == EventUserInputNeeded && ev.UserInput != nil {
			go func(reqID string) {
				elicitReplied <- router.RespondUserInput("sess-agy-1", reqID, map[string][]string{
					"target": {"staging"},
				})
			}(ev.UserInput.RequestID)
		}
	})
	if err != nil {
		t.Fatalf("agy ACP RunTurn failed: %v", err)
	}
	if err := <-approvalReplied; err != nil {
		t.Fatalf("RespondApproval failed: %v", err)
	}
	if err := <-elicitReplied; err != nil {
		t.Fatalf("RespondUserInput failed: %v", err)
	}
	if !strings.Contains(res.Text, "All fixed") {
		t.Fatalf("expected final answer text, got %q", res.Text)
	}
	if res.InputTokens != 1200 || res.CacheReadTokens != 450 || res.ContextWindow != 1048576 {
		t.Fatalf("expected live usage with cachedReadTokens + contextWindow, got %+v", res)
	}
	next := &TurnRequest{SessionID: "sess-agy-1", ToolID: "agy", WorkDir: workDir, WorkerIsolationKey: "iso-key-1"}
	if !router.CanResume(next) {
		t.Fatal("the original ACP worker should resume its own session")
	}
	next.WorkDir = t.TempDir()
	if router.CanResume(next) {
		t.Fatal("a different ACP working directory needs conversation history")
	}

	assertAgyFullEvents(t, events)

	res2, err := router.RunTurn(context.Background(), TurnRequest{
		SessionID:          "sess-agy-1",
		RunID:              "run-agy-2",
		ToolID:             "agy",
		BinaryPath:         "/usr/local/bin/agy",
		WorkDir:            workDir,
		Prompt:             "second turn",
		Model:              "gemini-4-neon",
		WorkerIsolationKey: "iso-key-1",
	}, nil)
	if err != nil {
		t.Fatalf("agy ACP Turn 2 failed: %v", err)
	}
	if !strings.Contains(res2.Text, "Turn 2 resumed") {
		t.Fatalf("expected Turn 2 resumed response, got %q", res2.Text)
	}
	if drv.prepareCount() != 1 {
		t.Fatalf("expected worker reuse on Turn 2 with same isolationKey, got %d spawns", drv.prepareCount())
	}

	router.DropSession("sess-agy-1")
	next.WorkDir = workDir
	if router.CanResume(next) {
		t.Fatal("dropped ACP session was still resumable")
	}
}

func assertAgyFullEvents(t *testing.T, events []CanonicalEvent) {
	t.Helper()
	var sawThink, sawToolCall, sawToolDone, sawDiff, sawUsage, sawApprove, sawElicit bool
	for _, ev := range events {
		switch ev.Kind {
		case EventThinkingDelta:
			sawThink = true
		case EventToolCall:
			if ev.BlockID == "tc-1" && ev.ToolKind == "command" {
				sawToolCall = true
			}
		case EventToolCompleted:
			if ev.BlockID == "tc-1" && ev.HasExitCode && ev.ExitCode == 0 {
				sawToolDone = true
			}
		case EventDiff:
			if ev.FilePath == "main.go" && ev.AddedLines == 1 && ev.DeletedLines == 1 {
				sawDiff = true
			}
		case EventUsageUpdated:
			if ev.CacheReadTokens == 450 && ev.ContextWindow == 1048576 {
				sawUsage = true
			}
		case EventApprovalNeeded:
			if ev.Approval != nil && strings.Contains(ev.Approval.ImpactScope, "main.go") {
				sawApprove = true
			}
		case EventUserInputNeeded:
			if ev.UserInput != nil && len(ev.UserInput.Questions) == 1 && ev.UserInput.Questions[0].ID == "target" {
				sawElicit = true
			}
		}
	}
	if !sawThink || !sawToolCall || !sawToolDone || !sawDiff || !sawUsage || !sawApprove || !sawElicit {
		t.Fatalf(
			"missing canonical ACP events: think=%v toolCall=%v toolDone=%v diff=%v usage=%v approve=%v elicit=%v",
			sawThink, sawToolCall, sawToolDone, sawDiff, sawUsage, sawApprove, sawElicit,
		)
	}
}

func runMockAgyACPFullServer() {
	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 0, 64*1024), 4<<20)
	turnCount := 0
	var gotMCP, gotThought, gotMode, gotSysPrompt bool

	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var env jsonRPCEnvelope
		if json.Unmarshal([]byte(line), &env) != nil {
			continue
		}
		switch env.Method {
		case "initialize":
			writeMockLine(map[string]any{
				"jsonrpc": "2.0",
				"id":      env.ID,
				"result": map[string]any{
					"protocolVersion": 1,
					"agentInfo":       map[string]string{"name": "Antigravity ACP Server", "version": "1.5.30"},
					"agentCapabilities": map[string]any{
						"sessionCapabilities": map[string]any{"close": map[string]any{}},
						"_meta": map[string]any{
							"antigravity": map[string]any{
								"systemPrompt": map[string]any{"append": true},
								"turnUsage":    true,
							},
						},
					},
				},
			})
		case "session/new":
			rawParams := string(env.Params)
			gotMCP = strings.Contains(rawParams, `"solir-coordinator"`) && strings.Contains(rawParams, `"tok-123"`)
			gotSysPrompt = strings.Contains(rawParams, `"Keep functions short."`)
			writeMockLine(map[string]any{
				"jsonrpc": "2.0",
				"id":      env.ID,
				"result": map[string]any{
					"sessionId": "acp-agy-sess-1",
					"models":    map[string]any{"currentModelId": "gemini-4-carbon"},
					"modes": map[string]any{
						"currentModeId": "default",
						"availableModes": []map[string]string{
							{"id": "default"},
							{"id": "plan"},
						},
					},
					"configOptions": []map[string]any{
						{
							"id":           "model",
							"currentValue": "gemini-4-carbon",
							"options":      []map[string]string{{"value": "gemini-4-neon"}},
						},
						{
							"id":           "thought_level",
							"currentValue": "high",
							"options":      []map[string]string{{"value": "high"}, {"value": "xhigh"}},
						},
					},
				},
			})
		case "session/set_config_option":
			if strings.Contains(string(env.Params), `"thought_level"`) && strings.Contains(string(env.Params), `"xhigh"`) {
				gotThought = true
			}
			writeMockLine(map[string]any{"jsonrpc": "2.0", "id": env.ID, "result": map[string]any{}})
		case "session/set_mode":
			if strings.Contains(string(env.Params), `"plan"`) {
				gotMode = true
			}
			writeMockLine(map[string]any{"jsonrpc": "2.0", "id": env.ID, "result": map[string]any{}})
		case "session/prompt":
			turnCount++
			if turnCount == 1 {
				runMockAgyTurn1(sc, env.ID, gotMCP && gotThought && gotMode && gotSysPrompt)
				continue
			}
			writeMockLine(map[string]any{
				"jsonrpc": "2.0",
				"method":  "session/update",
				"params": map[string]any{
					"sessionId": "acp-agy-sess-1",
					"update": map[string]any{
						"sessionUpdate": "agent_message_chunk",
						"content":       map[string]any{"type": "text", "text": "Turn 2 resumed"},
					},
				},
			})
			writeMockLine(map[string]any{
				"jsonrpc": "2.0",
				"id":      env.ID,
				"result":  map[string]any{"stopReason": "end_turn"},
			})
		}
	}
}

func runMockAgyTurn1(sc *bufio.Scanner, promptID json.RawMessage, configOK bool) {
	if !configOK {
		writeMockLine(map[string]any{
			"jsonrpc": "2.0",
			"id":      promptID,
			"error":   map[string]any{"code": -32000, "message": "missing expected MCP/thought/mode/systemPrompt config"},
		})
		return
	}
	writeMockLine(map[string]any{
		"jsonrpc": "2.0",
		"method":  "session/update",
		"params": map[string]any{
			"sessionId": "acp-agy-sess-1",
			"update": map[string]any{
				"sessionUpdate": "agent_thought_chunk",
				"content":       map[string]any{"type": "text", "text": "Checking main.go"},
			},
		},
	})
	writeMockLine(map[string]any{
		"jsonrpc": "2.0",
		"method":  "session/update",
		"params": map[string]any{
			"sessionId": "acp-agy-sess-1",
			"update": map[string]any{
				"sessionUpdate": "tool_call",
				"toolCallId":    "tc-1",
				"title":         "go test ./...",
				"kind":          "execute",
				"status":        "pending",
				"rawInput":      map[string]string{"command": "go test ./..."},
			},
		},
	})
	writeMockLine(map[string]any{
		"jsonrpc": "2.0",
		"id":      "perm-str-1",
		"method":  "session/request_permission",
		"params": map[string]any{
			"sessionId": "acp-agy-sess-1",
			"toolCall": map[string]any{
				"toolCallId": "tc-1",
				"title":      "go test ./...",
				"kind":       "execute",
				"locations":  []map[string]string{{"path": "main.go"}},
			},
			"options": []map[string]string{
				{"optionId": "allow_opt_id", "name": "Allow", "kind": "allow_once"},
				{"optionId": "deny_opt_id", "name": "Deny", "kind": "reject_once"},
			},
		},
	})
	if !sc.Scan() || !strings.Contains(sc.Text(), `"optionId":"allow_opt_id"`) || !strings.Contains(sc.Text(), `"outcome":"selected"`) {
		writeMockLine(map[string]any{
			"jsonrpc": "2.0",
			"id":      promptID,
			"error":   map[string]any{"code": -32001, "message": "bad permission reply: " + sc.Text()},
		})
		return
	}
	writeMockLine(map[string]any{
		"jsonrpc": "2.0",
		"id":      "elicit-str-1",
		"method":  "elicitation/create",
		"params": map[string]any{
			"sessionId":     "acp-agy-sess-1",
			"elicitationId": "elicit-1",
			"message":       "Pick target environment",
			"requestedSchema": map[string]any{
				"properties": map[string]any{
					"target": map[string]any{
						"title": "Target",
						"enum":  []string{"staging", "prod"},
					},
				},
			},
		},
	})
	if !sc.Scan() || !strings.Contains(sc.Text(), `"staging"`) {
		writeMockLine(map[string]any{
			"jsonrpc": "2.0",
			"id":      promptID,
			"error":   map[string]any{"code": -32002, "message": "bad elicitation reply: " + sc.Text()},
		})
		return
	}
	writeMockLine(map[string]any{
		"jsonrpc": "2.0",
		"method":  "session/update",
		"params": map[string]any{
			"sessionId": "acp-agy-sess-1",
			"update": map[string]any{
				"sessionUpdate": "tool_call_update",
				"toolCallId":    "tc-1",
				"title":         "go test ./...",
				"kind":          "execute",
				"status":        "completed",
				"rawOutput":     map[string]any{"output": "PASS", "exit_code": 0},
				"content": []map[string]any{
					{"type": "diff", "path": "main.go", "oldText": "old", "newText": "new"},
				},
			},
		},
	})
	writeMockLine(map[string]any{
		"jsonrpc": "2.0",
		"method":  "session/update",
		"params": map[string]any{
			"sessionId": "acp-agy-sess-1",
			"update": map[string]any{
				"sessionUpdate": "usage_update",
				"used":          1200,
				"size":          1048576,
				"_meta": map[string]any{
					"antigravity": map[string]any{
						"turnUsage": map[string]any{
							"inputTokens":      1200,
							"outputTokens":     300,
							"cachedReadTokens": 450,
						},
					},
				},
			},
		},
	})
	writeMockLine(map[string]any{
		"jsonrpc": "2.0",
		"method":  "session/update",
		"params": map[string]any{
			"sessionId": "acp-agy-sess-1",
			"update": map[string]any{
				"sessionUpdate": "agent_message_chunk",
				"content":       map[string]any{"type": "text", "text": "All fixed"},
			},
		},
	})
	writeMockLine(map[string]any{
		"jsonrpc": "2.0",
		"id":      promptID,
		"result":  map[string]any{"stopReason": "end_turn"},
	})
}
