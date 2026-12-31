package mcpwire

import (
	"encoding/json"
	"strings"
	"testing"
)

const toolForm = `{"threadId":"thread","turnId":"turn","serverName":"solir_coordinator","environmentId":null,"mode":"form","requestedSchema":{"type":"object","properties":{}},"_meta":{"codex_approval_kind":"mcp_tool_call","tool_name":"project_dispatch_thread","tool_params":{"prompt":"Review","id":9007199254740993},"persist":["session","always"]}}`

func TestCodexCallsMatchSinglePendingTool(t *testing.T) {
	var calls CodexCalls
	start := func(id string) {
		calls.Start(id, "solir_coordinator", "project_dispatch_thread", json.RawMessage(`{"id":9007199254740993,"prompt":"Review"}`))
	}
	take := func() (CodexToolCall, bool) {
		return calls.Take(json.RawMessage(toolForm), "thread", "turn")
	}
	if _, ok := take(); ok {
		t.Fatal("accepted before start")
	}
	start("a")
	start("b")
	if _, ok := take(); ok {
		t.Fatal("accepted ambiguous call")
	}
	calls.Finish("a")
	call, ok := take()
	if !ok || !call.HasPrompt || call.Target() != "solir_coordinator/project_dispatch_thread" || call.Arguments != `{"id":9007199254740993,"prompt":"Review"}` {
		t.Fatalf("lost matching call: %+v", call)
	}
	if _, ok := take(); ok {
		t.Fatal("replayed approval")
	}
	start("c")
	calls.Finish("c")
	if _, ok := take(); ok {
		t.Fatal("accepted after completion")
	}
}

func TestCodexCallsRejectMismatchedRequest(t *testing.T) {
	var calls CodexCalls
	calls.Start("a", "solir_coordinator", "project_dispatch_thread", json.RawMessage(`{"id":9007199254740993,"prompt":"Review"}`))
	for _, pair := range [][2]string{
		{`"thread"`, `"previous"`}, {`"turn"`, `"other"`},
		{`"solir_coordinator"`, `"solir-coordinator"`}, {`"project_dispatch_thread"`, `"project_stop_thread"`},
		{`"Review"`, `"Deploy"`}, {`9007199254740993`, `9007199254740992`},
		{`"mcp_tool_call"`, `"form"`}, {`"form"`, `"url"`},
		{`"environmentId":null`, `"environmentId":"remote"`}, {`"environmentId":null`, `"url":"https://example.invalid"`},
		{`"type":"object"`, `"type":"string"`}, {`"properties":{}`, `"properties":{"secret":{"type":"string"}}`},
		{`"properties":{}`, `"required":["input"],"properties":{}`}, {`"properties":{}`, `"properties":null`},
	} {
		raw := strings.Replace(toolForm, pair[0], pair[1], 1)
		if _, ok := calls.Take(json.RawMessage(raw), "thread", "turn"); ok {
			t.Fatalf("accepted replacement %v", pair)
		}
	}
	if _, ok := calls.Take(json.RawMessage(toolForm), "thread", "turn"); !ok {
		t.Fatal("invalid form consumed the real request")
	}
}

func TestCodexCallsMalformedArguments(t *testing.T) {
	for _, args := range []string{"null", "[]", "{", `{"prompt":null}`, `{"prompt":"  "}`, `{"prompt":42}`, `{"cli":"claude"}`} {
		if parseToolCall("s", "t", json.RawMessage(args)).HasPrompt {
			t.Fatalf("dispatched %q", args)
		}
	}
}
