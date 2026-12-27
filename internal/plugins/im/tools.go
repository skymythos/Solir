package im

import (
	"encoding/json"
	"errors"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

func ToolSpec(pluginID, name, desc, risk string, required []string, props map[string]any) plugins.PluginToolSpec {
	params := map[string]any{
		"type":       "object",
		"properties": props,
	}
	if len(required) > 0 {
		params["required"] = required
	}
	return plugins.PluginToolSpec{
		PluginID: pluginID,
		RiskTier: risk,
		Def: mcp.ToolDef{
			Name:        name,
			Description: desc,
			Parameters:  params,
		},
	}
}

func (s *Session) BindThread(call plugins.PluginToolCall, index *bridgeindex.Store, bound func(string, string)) (mcp.ToolResult, error) {
	if index == nil {
		return mcp.ToolResult{}, errors.New("bridge index is unavailable")
	}
	var in struct {
		ChatID   string `json:"chat_id"`
		ThreadID string `json:"thread_id"`
		Channel  string `json:"channel"`
		ThreadTS string `json:"thread_ts"`
	}
	if err := json.Unmarshal(call.Input, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	ch, thread, key := strings.TrimSpace(in.ChatID), in.ThreadID, "chat_id"
	if s.provider.UseChannel {
		ch, thread, key = strings.TrimSpace(in.Channel), in.ThreadTS, "channel"
	}
	sid := strings.TrimSpace(call.SessionID)
	if ch == "" || sid == "" {
		return mcp.ToolResult{}, errors.New(key + " and session_id are required")
	}
	route := bridgeindex.IMRoute{
		PluginID:  s.provider.PluginID,
		ChatID:    ch,
		ThreadID:  strings.TrimSpace(thread),
		SessionID: sid,
		ProjectID: strings.TrimSpace(call.ProjectID),
	}
	if err := index.PutIMRoute(route); err != nil {
		return mcp.ToolResult{}, err
	}
	if bound != nil {
		bound(sid, s.provider.PluginID)
	}
	return plugins.JSONToolResult(route)
}
