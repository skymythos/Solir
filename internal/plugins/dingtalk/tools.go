package dingtalk

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/plugins/im"
)

func (r *Runtime) Tools() []plugins.PluginToolSpec {
	return []plugins.PluginToolSpec{
		im.ToolSpec(PluginID, "dingtalk_send_message", "Send a text message to a DingTalk group conversation.", plugins.ToolRiskConfirm, []string{"chat_id", "text"}, map[string]any{
			"chat_id": map[string]any{"type": "string"},
			"text":    map[string]any{"type": "string"},
		}),
		im.ToolSpec(PluginID, "dingtalk_send_card", "Send an ActionCard summary to a DingTalk group conversation.", plugins.ToolRiskConfirm, []string{"chat_id", "text"}, map[string]any{
			"chat_id": map[string]any{"type": "string"},
			"title":   map[string]any{"type": "string"},
			"text":    map[string]any{"type": "string"},
		}),
		im.ToolSpec(PluginID, "dingtalk_bind_session_route", "Bind a DingTalk conversation return route to the active Solir session.", plugins.ToolRiskRead, []string{"chat_id"}, map[string]any{
			"chat_id": map[string]any{"type": "string"},
		}),
	}
}

func (r *Runtime) InvokeTool(ctx context.Context, call plugins.PluginToolCall) (mcp.ToolResult, error) {
	tool := strings.TrimSpace(call.ToolName)
	switch tool {
	case "dingtalk_send_message", "dingtalk_send_card":
		return r.toolSend(ctx, call.Input, tool == "dingtalk_send_card")
	case "dingtalk_bind_session_route":
		return r.toolBindSessionRoute(call)
	default:
		return mcp.ToolResult{}, errors.New("unknown dingtalk tool: " + call.ToolName)
	}
}

func (r *Runtime) toolSend(ctx context.Context, raw json.RawMessage, card bool) (mcp.ToolResult, error) {
	var in struct {
		ChatID string `json:"chat_id"`
		Title  string `json:"title"`
		Text   string `json:"text"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	chatID := firstNonEmpty(in.ChatID, r.session.DefaultChatID())
	if chatID == "" || strings.TrimSpace(in.Text) == "" {
		return mcp.ToolResult{}, errors.New("chat_id and text are required")
	}
	clientID, clientSecret, ok := r.session.Credentials()
	if !ok {
		return mcp.ToolResult{}, errors.New("client_id and client_secret are required")
	}
	var msgID string
	var err error
	if card {
		msgID, err = r.cfg.Client.SendGroupActionCard(ctx, clientID, clientSecret, chatID, BuildReplyActionCard(in.Title, in.Text))
	} else {
		msgID, err = r.cfg.Client.SendGroupText(ctx, clientID, clientSecret, chatID, in.Text)
	}
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(map[string]any{"ok": true, "message_id": msgID, "chat_id": chatID})
}

func (r *Runtime) toolBindSessionRoute(call plugins.PluginToolCall) (mcp.ToolResult, error) {
	if r.cfg.BridgeIndex == nil {
		return mcp.ToolResult{}, errors.New("bridge index is unavailable")
	}
	var in struct {
		ChatID string `json:"chat_id"`
	}
	if err := json.Unmarshal(call.Input, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	chatID := firstNonEmpty(in.ChatID, r.session.DefaultChatID())
	if chatID == "" || strings.TrimSpace(call.SessionID) == "" {
		return mcp.ToolResult{}, errors.New("chat_id and active session are required")
	}
	if err := r.cfg.BridgeIndex.PutIMRoute(bridgeindex.IMRoute{
		PluginID:  PluginID,
		ChatID:    chatID,
		SessionID: strings.TrimSpace(call.SessionID),
	}); err != nil {
		return mcp.ToolResult{}, err
	}
	if r.cfg.OnSessionRouteBound != nil {
		r.cfg.OnSessionRouteBound(strings.TrimSpace(call.SessionID), PluginID)
	}
	return plugins.JSONToolResult(map[string]any{"ok": true, "plugin_id": PluginID, "chat_id": chatID})
}
