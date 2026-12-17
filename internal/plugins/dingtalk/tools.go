package dingtalk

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
		r.makeToolSpec("dingtalk_send_message", "Send a text message to a DingTalk group conversation.", plugins.ToolRiskConfirm, []string{"chat_id", "text"}, map[string]any{
			"chat_id": map[string]any{"type": "string"},
			"text":    map[string]any{"type": "string"},
		}),
		r.makeToolSpec("dingtalk_send_card", "Send an ActionCard summary to a DingTalk group conversation.", plugins.ToolRiskConfirm, []string{"chat_id", "text"}, map[string]any{
			"chat_id": map[string]any{"type": "string"},
			"title":   map[string]any{"type": "string"},
			"text":    map[string]any{"type": "string"},
		}),
		r.makeToolSpec("dingtalk_bind_session_route", "Bind a DingTalk conversation return route to the active Solir session.", plugins.ToolRiskRead, []string{"chat_id"}, map[string]any{
			"chat_id": map[string]any{"type": "string"},
		}),
	}
}

func (r *Runtime) InvokeTool(ctx context.Context, call plugins.PluginToolCall) (piruntime.ToolResult, error) {
	switch strings.TrimSpace(call.ToolName) {
	case "dingtalk_send_message":
		return r.toolSendMessage(ctx, call.Input)
	case "dingtalk_send_card":
		return r.toolSendCard(ctx, call.Input)
	case "dingtalk_bind_session_route":
		return r.toolBindSessionRoute(call)
	default:
		return piruntime.ToolResult{}, errors.New("unknown dingtalk tool: " + call.ToolName)
	}
}

func (r *Runtime) toolSendMessage(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ChatID string `json:"chat_id"`
		Text   string `json:"text"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	chatID := firstNonEmpty(in.ChatID, r.defaultChatID())
	if chatID == "" || strings.TrimSpace(in.Text) == "" {
		return piruntime.ToolResult{}, errors.New("chat_id and text are required")
	}
	clientID, clientSecret, ok := r.credentials()
	if !ok {
		return piruntime.ToolResult{}, errors.New("client_id and client_secret are required")
	}
	msgID, err := r.client.SendGroupText(ctx, clientID, clientSecret, chatID, in.Text)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(map[string]any{"ok": true, "message_id": msgID, "chat_id": chatID})
}

func (r *Runtime) toolSendCard(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ChatID string `json:"chat_id"`
		Title  string `json:"title"`
		Text   string `json:"text"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	chatID := firstNonEmpty(in.ChatID, r.defaultChatID())
	if chatID == "" || strings.TrimSpace(in.Text) == "" {
		return piruntime.ToolResult{}, errors.New("chat_id and text are required")
	}
	clientID, clientSecret, ok := r.credentials()
	if !ok {
		return piruntime.ToolResult{}, errors.New("client_id and client_secret are required")
	}
	card := BuildReplyActionCard(in.Title, in.Text)
	msgID, err := r.client.SendGroupActionCard(ctx, clientID, clientSecret, chatID, card)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(map[string]any{"ok": true, "message_id": msgID, "chat_id": chatID})
}

func (r *Runtime) toolBindSessionRoute(call plugins.PluginToolCall) (piruntime.ToolResult, error) {
	if r.cfg.BridgeIndex == nil {
		return piruntime.ToolResult{}, errors.New("bridge index is unavailable")
	}
	var in struct {
		ChatID string `json:"chat_id"`
	}
	if err := json.Unmarshal(call.Input, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	chatID := firstNonEmpty(in.ChatID, r.defaultChatID())
	if chatID == "" || strings.TrimSpace(call.SessionID) == "" {
		return piruntime.ToolResult{}, errors.New("chat_id and active session are required")
	}
	if err := r.cfg.BridgeIndex.PutIMRoute(bridgeindex.IMRoute{
		PluginID:  PluginID,
		ChatID:    chatID,
		SessionID: strings.TrimSpace(call.SessionID),
	}); err != nil {
		return piruntime.ToolResult{}, err
	}
	if r.cfg.OnSessionRouteBound != nil {
		r.cfg.OnSessionRouteBound(strings.TrimSpace(call.SessionID), PluginID)
	}
	return jsonResult(map[string]any{"ok": true, "plugin_id": PluginID, "chat_id": chatID})
}

func jsonResult(v any) (piruntime.ToolResult, error) {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return piruntime.TextToolResult(string(b), nil), nil
}
