package slack

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	"github.com/SkyMythos-ai/skybot/internal/piruntime"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

func (r *Runtime) makeToolSpec(name, desc, risk string, required []string, props map[string]any) plugins.PluginToolSpec {
	params := map[string]any{
		"type":       "object",
		"properties": props,
	}
	if len(required) > 0 {
		params["required"] = required
	}
	return plugins.PluginToolSpec{
		PluginID: PluginID,
		RiskTier: risk,
		Def: piruntime.ToolDef{
			Name:        name,
			Description: desc,
			Parameters:  params,
		},
	}
}

func (r *Runtime) buildToolSpecs() []plugins.PluginToolSpec {
	return []plugins.PluginToolSpec{
		r.makeToolSpec("slack_send_message", "Post a message or Block Kit card to a Slack channel or DM.", plugins.ToolRiskConfirm, []string{"channel", "text"}, map[string]any{
			"channel": map[string]any{"type": "string"},
			"text":    map[string]any{"type": "string"},
			"title":   map[string]any{"type": "string"},
		}),
		r.makeToolSpec("slack_reply_thread", "Reply inside a Slack message thread.", plugins.ToolRiskConfirm, []string{"channel", "thread_ts", "text"}, map[string]any{
			"channel":   map[string]any{"type": "string"},
			"thread_ts": map[string]any{"type": "string"},
			"text":      map[string]any{"type": "string"},
		}),
		r.makeToolSpec("slack_list_channels", "List Slack channels and DMs accessible to the bot.", plugins.ToolRiskRead, nil, map[string]any{
			"limit": map[string]any{"type": "integer"},
		}),
		r.makeToolSpec("slack_list_history", "Read recent messages from a Slack channel.", plugins.ToolRiskRead, []string{"channel"}, map[string]any{
			"channel": map[string]any{"type": "string"},
			"limit":   map[string]any{"type": "integer"},
		}),
		r.makeToolSpec("slack_bind_session_route", "Bind a Slack channel and optional thread_ts return route to the active Solir session.", plugins.ToolRiskRead, []string{"channel"}, map[string]any{
			"channel":   map[string]any{"type": "string"},
			"thread_ts": map[string]any{"type": "string"},
		}),
	}
}

func (r *Runtime) InvokeTool(ctx context.Context, call plugins.PluginToolCall) (piruntime.ToolResult, error) {
	switch strings.TrimSpace(call.ToolName) {
	case "slack_send_message":
		return r.toolSendMessage(ctx, call.Input)
	case "slack_reply_thread":
		return r.toolReplyThread(ctx, call.Input)
	case "slack_list_channels":
		return r.toolListChannels(ctx, call.Input)
	case "slack_list_history":
		return r.toolListHistory(ctx, call.Input)
	case "slack_bind_session_route":
		return r.toolBindSessionRoute(call)
	default:
		return piruntime.ToolResult{}, errors.New("unknown slack tool: " + call.ToolName)
	}
}

func (r *Runtime) toolSendMessage(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		Channel string `json:"channel"`
		Text    string `json:"text"`
		Title   string `json:"title"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	if strings.TrimSpace(in.Channel) == "" || strings.TrimSpace(in.Text) == "" {
		return piruntime.ToolResult{}, errors.New("channel and text are required")
	}
	botTok, _, ok := r.credentials()
	if !ok {
		return piruntime.ToolResult{}, errors.New("bot_token and app_token are required")
	}
	var blocks []map[string]any
	if strings.TrimSpace(in.Title) != "" {
		blocks = BuildReplyBlocks(in.Title, in.Text, nil)
	}
	ts, err := r.client.PostMessage(ctx, botTok, in.Channel, "", in.Text, blocks)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(map[string]string{"ts": ts})
}

func (r *Runtime) toolReplyThread(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		Channel  string `json:"channel"`
		ThreadTS string `json:"thread_ts"`
		Text     string `json:"text"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	if strings.TrimSpace(in.Channel) == "" || strings.TrimSpace(in.ThreadTS) == "" || strings.TrimSpace(in.Text) == "" {
		return piruntime.ToolResult{}, errors.New("channel, thread_ts, and text are required")
	}
	botTok, _, ok := r.credentials()
	if !ok {
		return piruntime.ToolResult{}, errors.New("bot_token and app_token are required")
	}
	ts, err := r.client.PostMessage(ctx, botTok, in.Channel, in.ThreadTS, in.Text, nil)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(map[string]string{"ts": ts})
}

func (r *Runtime) toolListChannels(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		Limit int `json:"limit"`
	}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &in); err != nil {
			return piruntime.ToolResult{}, err
		}
	}
	botTok, _, ok := r.credentials()
	if !ok {
		return piruntime.ToolResult{}, errors.New("bot_token and app_token are required")
	}
	channels, err := r.client.ListChannels(ctx, botTok, in.Limit)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(channels)
}

func (r *Runtime) toolListHistory(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		Channel string `json:"channel"`
		Limit   int    `json:"limit"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	botTok, _, ok := r.credentials()
	if !ok {
		return piruntime.ToolResult{}, errors.New("bot_token and app_token are required")
	}
	msgs, err := r.client.ListHistory(ctx, botTok, in.Channel, in.Limit)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(msgs)
}

func (r *Runtime) toolBindSessionRoute(call plugins.PluginToolCall) (piruntime.ToolResult, error) {
	if r.cfg.BridgeIndex == nil {
		return piruntime.ToolResult{}, errors.New("bridge index is unavailable")
	}
	var in struct {
		Channel  string `json:"channel"`
		ThreadTS string `json:"thread_ts"`
	}
	if err := json.Unmarshal(call.Input, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	ch := strings.TrimSpace(in.Channel)
	sid := strings.TrimSpace(call.SessionID)
	if ch == "" || sid == "" {
		return piruntime.ToolResult{}, errors.New("channel and session_id are required")
	}
	route := bridgeindex.IMRoute{
		PluginID:  PluginID,
		ChatID:    ch,
		ThreadID:  strings.TrimSpace(in.ThreadTS),
		SessionID: sid,
		ProjectID: strings.TrimSpace(call.ProjectID),
	}
	if err := r.cfg.BridgeIndex.PutIMRoute(route); err != nil {
		return piruntime.ToolResult{}, err
	}
	if r.cfg.OnSessionRouteBound != nil {
		r.cfg.OnSessionRouteBound(sid, PluginID)
	}
	return jsonResult(route)
}

func jsonResult(v any) (piruntime.ToolResult, error) {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return piruntime.TextToolResult(string(b), nil), nil
}
