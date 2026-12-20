package adapters

import (
	"encoding/json"
	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"testing"
)

func TestACPDispatchRequiresBoundServer(t *testing.T) {
	p := parsedTurnRequest{sessionID: "sid", toolID: "agy", readOnly: true, execSpecBase: sandbox.ExecSpec{CoordinatorSocket: "sock", CoordinatorBinary: "solird"}, mcpServers: []isolation.MCPServerSpec{{Name: "solir-coordinator", Command: "solird", Args: []string{"coordinator-mcp", "--socket", "sock", "--project-id", "pid", "--session-id", "sid"}}}}
	raw := json.RawMessage(`{"ServerName":"solir-coordinator","ToolName":"project_dispatch_thread","Arguments":{"cli":"claude"}}`)
	call := &acpPermToolCall{Kind: "execute", Name: "call_mcp_tool", Title: "MCP Tool project_dispatch_thread", RawInput: raw, Args: raw}
	if !p.coordinatorDispatch(call) {
		t.Fatal("expected bound dispatch")
	}
	call.Args = nil
	if p.coordinatorDispatch(call) {
		t.Fatal("title spoof accepted")
	}
	call.Args = raw
	p.sessionID = "other"
	if p.coordinatorDispatch(call) {
		t.Fatal("wrong socket scope accepted")
	}
}
