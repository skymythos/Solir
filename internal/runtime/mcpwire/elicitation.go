package mcpwire

import (
	"bytes"
	"encoding/json"
	"strings"
)

const (
	CodexElicitation = "mcpServer/elicitation/request"
	toolAccept       = "accept"
	toolDecline      = "decline"
)

type CodexToolCall struct {
	Server, Tool, Arguments string
	HasPrompt               bool
}

type CodexCalls struct {
	pending map[string]CodexToolCall
}

type toolElicitation struct {
	ThreadID, TurnID, ServerName, Mode string
	EnvironmentID, URL                 *string
	RequestedSchema                    struct {
		Type       string
		Properties map[string]json.RawMessage
		Required   []string
	}
	Meta struct {
		Kind      string          `json:"codex_approval_kind"`
		Tool      string          `json:"tool_name"`
		Arguments json.RawMessage `json:"tool_params"`
	} `json:"_meta"`
}

func HasDispatchPrompt(params map[string]any) bool {
	prompt, ok := params["prompt"].(string)
	return ok && strings.TrimSpace(prompt) != ""
}

func parseToolCall(server, tool string, raw json.RawMessage) CodexToolCall {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var params map[string]any
	if decoder.Decode(&params) != nil || params == nil {
		return CodexToolCall{}
	}
	canonical, err := json.Marshal(params)
	if err != nil {
		return CodexToolCall{}
	}
	return CodexToolCall{Server: server, Tool: tool, Arguments: string(canonical), HasPrompt: HasDispatchPrompt(params)}
}

func (c *CodexCalls) Start(id, server, tool string, args json.RawMessage) {
	if id == "" || server == "" || tool == "" {
		return
	}
	if c.pending == nil {
		c.pending = make(map[string]CodexToolCall)
	}
	c.pending[id] = parseToolCall(server, tool, args)
}

func (c *CodexCalls) Finish(id string) {
	delete(c.pending, id)
}

func (p toolElicitation) matches(thread, turn string) bool {
	if thread == "" || turn == "" || p.ThreadID != thread || p.TurnID != turn || p.EnvironmentID != nil || p.URL != nil {
		return false
	}
	schema := p.RequestedSchema
	return p.Meta.Kind == "mcp_tool_call" && p.Mode == "form" && schema.Type == "object" &&
		schema.Properties != nil && len(schema.Properties) == 0 && len(schema.Required) == 0
}

func (c *CodexCalls) Take(raw json.RawMessage, thread, turn string) (CodexToolCall, bool) {
	var req toolElicitation
	if json.Unmarshal(raw, &req) != nil || !req.matches(thread, turn) {
		return CodexToolCall{}, false
	}
	call := parseToolCall(req.ServerName, req.Meta.Tool, req.Meta.Arguments)
	if call.Arguments == "" {
		return CodexToolCall{}, false
	}
	var id string
	for key, pending := range c.pending {
		if pending != call {
			continue
		}
		if id != "" {
			return CodexToolCall{}, false
		}
		id = key
	}
	c.Finish(id)
	return call, id != ""
}

func (call CodexToolCall) Target() string {
	return call.Server + "/" + call.Tool
}

func CodexToolAnswer(accept bool) map[string]any {
	if accept {
		return map[string]any{"action": toolAccept, "content": map[string]any{}}
	}
	return map[string]any{"action": toolDecline, "content": nil}
}
