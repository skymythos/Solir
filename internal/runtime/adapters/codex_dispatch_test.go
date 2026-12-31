package adapters

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

func TestCodexDispatchRequiresBoundServer(t *testing.T) {
	for _, test := range []struct {
		name, server, tool, prompt string
		allowed                    bool
	}{
		{"verified", "solir_coordinator", "project_dispatch_thread", "Review", true},
		{"session", "solir_coordinator", "project_dispatch_thread", "Review", false},
		{"alias", "solir_coordinator", "project_dispatch_thread", "Review", false},
		{"empty", "solir_coordinator", "project_dispatch_thread", " ", false},
		{"foreign", "other", "project_dispatch_thread", "Review", false},
		{"stop", "solir_coordinator", "project_stop_thread", "Review", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			p := boundDispatcher("codex")
			if test.name == "session" {
				p.sessionID = "other"
			}
			if test.name == "alias" {
				p.mcpServers = append(p.mcpServers, mcpwire.Server{Name: "solir_coordinator"})
			}
			prompt := recordCodexDispatch(t, &p, test.server, test.tool, test.prompt)
			if (prompt.CoordinatorProject == "pid") != test.allowed {
				t.Fatalf("unexpected project %+v", prompt)
			}
			for _, mode := range []string{"auto", "full", "ask"} {
				scope := PermissionScope{ToolID: "codex", Mode: mode, Local: true, ReadOnly: true, DispatchGranted: true}
				if scope.Assess(*prompt).Allows(prompt.Kind, prompt.Target) != (test.allowed && mode != "ask") {
					t.Fatalf("incorrect %s dispatch policy", mode)
				}
				scope.DispatchGranted = false
				if scope.Assess(*prompt).Allows(prompt.Kind, prompt.Target) {
					t.Fatal("dispatch without a live grant")
				}
			}
		})
	}
}

func recordCodexDispatch(t *testing.T, p *parsedTurnRequest, server, tool, prompt string) *ApprovalPrompt {
	t.Helper()
	var events []CanonicalEvent
	p.scrub = func(s string) string { return s }
	p.sink = func(ev CanonicalEvent) { events = append(events, ev) }
	turn := &codexActiveTurn{threadID: "t", turnID: "r", approvals: map[string]codexPendingApproval{}}
	state := &codexTurnState{}
	args := fmt.Sprintf(`{"prompt":%q}`, prompt)
	state.mcp.Start("item", server, tool, json.RawMessage(args))
	raw := fmt.Sprintf(`{"threadId":"t","turnId":"r","serverName":%q,"mode":"form","requestedSchema":{"type":"object","properties":{}},"_meta":{"codex_approval_kind":"mcp_tool_call","tool_name":%q,"tool_params":%s}}`, server, tool, args)
	env := agentio.Envelope{Method: mcpwire.CodexElicitation, Params: json.RawMessage(raw)}
	if err := handleCodexToolApproval(env, turn, p, state); err != nil || len(events) != 0 {
		t.Fatal("notification accepted as a request")
	}
	env.ID = json.RawMessage("4")
	if done, err := handleCodexEnvelope(env, turn, p, state); err != nil || done || len(events) != 1 || events[0].Kind != EventApprovalNeeded || events[0].Approval == nil {
		t.Fatalf("missing tool approval: %v", err)
	}
	approval := events[0].Approval
	pending, ok := turn.popApproval(approval.RequestID)
	if !ok || string(pending.rpcID) != "4" || pending.method != env.Method || approval.Target != server+"/"+tool {
		t.Fatalf("incorrect approval %+v", approval)
	}
	if _, ok := turn.popApproval(approval.RequestID); ok {
		t.Fatal("pending approval replayed")
	}
	return approval
}

func TestCodexDispatchOneShotAnswer(t *testing.T) {
	pending := codexPendingApproval{method: mcpwire.CodexElicitation}
	for _, decision := range []string{"accept", "acceptForSession", "decline", "cancel", "unknown"} {
		expected := `{"action":"decline","content":null}`
		if decision == "accept" || decision == "acceptForSession" {
			expected = `{"action":"accept","content":{}}`
		}
		raw, err := json.Marshal(buildCodexApprovalResponsePayload(pending, decision))
		if err != nil || string(raw) != expected {
			t.Fatalf("%s: %s %v", decision, raw, err)
		}
	}
}
