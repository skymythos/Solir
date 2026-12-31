package adapters

import (
	"encoding/json"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func TestACPDispatchRequiresBoundServer(t *testing.T) {
	p := boundDispatcher("agy")
	raw := json.RawMessage(`{"ServerName":"solir-coordinator","ToolName":"project_dispatch_thread","Arguments":{"cli":"claude","prompt":"Review the README"}}`)
	call := &acpPermToolCall{Kind: "execute", Name: "call_mcp_tool", Title: "MCP Tool project_dispatch_thread", RawInput: raw, Args: raw}
	if p.acpDispatchProject(call) != "pid" {
		t.Fatal("expected bound dispatch")
	}
	call.Args = nil
	if p.acpDispatchProject(call) != "" {
		t.Fatal("title spoof accepted")
	}
	bad := json.RawMessage(`{"ServerName":"solir-coordinator","ToolName":"project_dispatch_thread","Arguments":{"cli":"claude"}}`)
	call.RawInput, call.Args = bad, bad
	if p.acpDispatchProject(call) != "" {
		t.Fatal("empty assignment allowed")
	}
	call.RawInput, call.Args = raw, raw
	p.sessionID = "other"
	if p.acpDispatchProject(call) != "" {
		t.Fatal("wrong socket scope accepted")
	}
}

func boundDispatcher(tool string) parsedTurnRequest {
	return parsedTurnRequest{sessionID: "sid", toolID: tool, readOnly: true, execSpecBase: sandbox.ExecSpec{CoordinatorSocket: "sock", CoordinatorBinary: "solird"}, mcpServers: []mcpwire.Server{{Name: "solir-coordinator", Command: "solird", Args: []string{"coordinator-mcp", "--socket", "sock", "--project-id", "pid", "--session-id", "sid"}}}}
}

func TestClaudeDispatchRequiresBoundServer(t *testing.T) {
	p := boundDispatcher("claude")
	args := map[string]any{"cli": "codex", "prompt": "Review the README"}
	if p.claudeDispatchProject(claudeDispatchTool, args) != "pid" {
		t.Fatal("missing bound dispatch")
	}
	for _, name := range []string{"project_dispatch_thread", "mcp__other__project_dispatch_thread", claudeDispatchTool + " ", "mcp__solir-coordinator__project_stop_thread"} {
		if p.claudeDispatchProject(name, args) != "" {
			t.Fatalf("unverified tool %q", name)
		}
	}
	if p.claudeDispatchProject(claudeDispatchTool, nil) != "" {
		t.Fatal("empty dispatch")
	}
	for _, change := range []func(*parsedTurnRequest){
		func(p *parsedTurnRequest) { p.toolID = "agy" },
		func(p *parsedTurnRequest) { p.readOnly = false },
		func(p *parsedTurnRequest) { p.sessionID = "retired" },
		func(p *parsedTurnRequest) { p.execSpecBase.CoordinatorSocket = "wrong" },
		func(p *parsedTurnRequest) { p.execSpecBase.CoordinatorBinary = "wrong" },
		func(p *parsedTurnRequest) { p.mcpServers = append(p.mcpServers, p.mcpServers[0]) },
	} {
		other := boundDispatcher("claude")
		change(&other)
		if other.claudeDispatchProject(claudeDispatchTool, args) != "" {
			t.Fatal("grant escaped coordinator binding")
		}
	}
}
