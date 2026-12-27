package slack

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/plugins/im"
)

func (r *Runtime) Tools() []plugins.PluginToolSpec {
	return []plugins.PluginToolSpec{
		im.ToolSpec(PluginID, "slack_send_message", "Post a message or Block Kit card to a Slack channel or DM.", plugins.ToolRiskConfirm, []string{"channel", "text"}, map[string]any{
			"channel": map[string]any{"type": "string"},
			"text":    map[string]any{"type": "string"},
			"title":   map[string]any{"type": "string"},
		}),
		im.ToolSpec(PluginID, "slack_reply_thread", "Reply inside a Slack message thread.", plugins.ToolRiskConfirm, []string{"channel", "thread_ts", "text"}, map[string]any{
			"channel":   map[string]any{"type": "string"},
			"thread_ts": map[string]any{"type": "string"},
			"text":      map[string]any{"type": "string"},
		}),
		im.ToolSpec(PluginID, "slack_list_channels", "List Slack channels and DMs accessible to the bot.", plugins.ToolRiskRead, nil, map[string]any{
			"limit": map[string]any{"type": "integer"},
		}),
		im.ToolSpec(PluginID, "slack_list_history", "Read recent messages from a Slack channel.", plugins.ToolRiskRead, []string{"channel"}, map[string]any{
			"channel": map[string]any{"type": "string"},
			"limit":   map[string]any{"type": "integer"},
		}),
		im.ToolSpec(PluginID, "slack_bind_session_route", "Bind a Slack channel and optional thread_ts return route to the active Solir session.", plugins.ToolRiskRead, []string{"channel"}, map[string]any{
			"channel":   map[string]any{"type": "string"},
			"thread_ts": map[string]any{"type": "string"},
		}),
	}
}

func (r *Runtime) InvokeTool(ctx context.Context, call plugins.PluginToolCall) (mcp.ToolResult, error) {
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
		return r.session.BindThread(call, r.cfg.BridgeIndex, r.cfg.OnSessionRouteBound)
	default:
		return mcp.ToolResult{}, errors.New("unknown slack tool: " + call.ToolName)
	}
}

func (r *Runtime) toolSendMessage(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		Channel string `json:"channel"`
		Text    string `json:"text"`
		Title   string `json:"title"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	if strings.TrimSpace(in.Channel) == "" || strings.TrimSpace(in.Text) == "" {
		return mcp.ToolResult{}, errors.New("channel and text are required")
	}
	botTok, _, ok := r.session.Credentials()
	if !ok {
		return mcp.ToolResult{}, errors.New("bot_token and app_token are required")
	}
	var blocks []map[string]any
	if strings.TrimSpace(in.Title) != "" {
		blocks = BuildReplyBlocks(in.Title, in.Text, nil)
	}
	ts, err := r.cfg.Client.PostMessage(ctx, botTok, in.Channel, "", in.Text, blocks)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(map[string]string{"ts": ts})
}

func (r *Runtime) toolReplyThread(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		Channel  string `json:"channel"`
		ThreadTS string `json:"thread_ts"`
		Text     string `json:"text"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	if strings.TrimSpace(in.Channel) == "" || strings.TrimSpace(in.ThreadTS) == "" || strings.TrimSpace(in.Text) == "" {
		return mcp.ToolResult{}, errors.New("channel, thread_ts, and text are required")
	}
	botTok, _, ok := r.session.Credentials()
	if !ok {
		return mcp.ToolResult{}, errors.New("bot_token and app_token are required")
	}
	ts, err := r.cfg.Client.PostMessage(ctx, botTok, in.Channel, in.ThreadTS, in.Text, nil)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(map[string]string{"ts": ts})
}

func (r *Runtime) toolListChannels(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		Limit int `json:"limit"`
	}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &in); err != nil {
			return mcp.ToolResult{}, err
		}
	}
	botTok, _, ok := r.session.Credentials()
	if !ok {
		return mcp.ToolResult{}, errors.New("bot_token and app_token are required")
	}
	channels, err := r.cfg.Client.ListChannels(ctx, botTok, in.Limit)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(channels)
}

func (r *Runtime) toolListHistory(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		Channel string `json:"channel"`
		Limit   int    `json:"limit"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	botTok, _, ok := r.session.Credentials()
	if !ok {
		return mcp.ToolResult{}, errors.New("bot_token and app_token are required")
	}
	msgs, err := r.cfg.Client.ListHistory(ctx, botTok, in.Channel, in.Limit)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(msgs)
}
