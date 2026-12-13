package feishulark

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
		PluginID: r.spec.PluginID,
		RiskTier: risk,
		Def: piruntime.ToolDef{
			Name:        r.spec.ToolPrefix + name,
			Description: desc,
			Parameters:  params,
		},
	}
}

func (r *Runtime) buildToolSpecs() []plugins.PluginToolSpec {
	nameLabel := r.spec.DisplayName
	return []plugins.PluginToolSpec{
		r.makeToolSpec("send_message", "Send a text message to a "+nameLabel+" chat_id or open_id.", plugins.ToolRiskConfirm, []string{"receive_id", "text"}, map[string]any{
			"receive_id_type": map[string]any{"type": "string", "description": "chat_id, open_id, or user_id"},
			"receive_id":      map[string]any{"type": "string"},
			"text":            map[string]any{"type": "string"},
		}),
		r.makeToolSpec("reply_message", "Reply to a specific "+nameLabel+" message ID, optionally inside its thread.", plugins.ToolRiskConfirm, []string{"message_id", "text"}, map[string]any{
			"message_id":      map[string]any{"type": "string"},
			"text":            map[string]any{"type": "string"},
			"reply_in_thread": map[string]any{"type": "boolean"},
		}),
		r.makeToolSpec("send_card", "Send an interactive CardKit 2.0 markdown summary card to a "+nameLabel+" chat.", plugins.ToolRiskConfirm, []string{"receive_id", "body"}, map[string]any{
			"receive_id_type": map[string]any{"type": "string"},
			"receive_id":      map[string]any{"type": "string"},
			"title":           map[string]any{"type": "string"},
			"body":            map[string]any{"type": "string"},
		}),
		r.makeToolSpec("list_chats", "List accessible "+nameLabel+" chats/groups for the configured bot.", plugins.ToolRiskRead, nil, map[string]any{
			"page_size": map[string]any{"type": "integer"},
		}),
		r.makeToolSpec("list_messages", "List recent messages inside a "+nameLabel+" chat.", plugins.ToolRiskRead, []string{"chat_id"}, map[string]any{
			"chat_id":   map[string]any{"type": "string"},
			"page_size": map[string]any{"type": "integer"},
		}),
		r.makeToolSpec("bind_session_route", "Bind a "+nameLabel+" chat/thread return route to the active Solir session.", plugins.ToolRiskRead, []string{"chat_id"}, map[string]any{
			"chat_id":   map[string]any{"type": "string"},
			"thread_id": map[string]any{"type": "string"},
		}),
	}
}

func (r *Runtime) InvokeTool(ctx context.Context, call plugins.PluginToolCall) (piruntime.ToolResult, error) {
	suffix := strings.TrimPrefix(call.ToolName, r.spec.ToolPrefix)
	switch suffix {
	case "send_message":
		return r.toolSendMessage(ctx, call.Input)
	case "reply_message":
		return r.toolReplyMessage(ctx, call.Input)
	case "send_card":
		return r.toolSendCard(ctx, call.Input)
	case "list_chats":
		return r.toolListChats(ctx, call.Input)
	case "list_messages":
		return r.toolListMessages(ctx, call.Input)
	case "bind_session_route":
		return r.toolBindSessionRoute(call)
	default:
		return piruntime.ToolResult{}, errors.New("unknown feishu/lark tool: " + call.ToolName)
	}
}

func (r *Runtime) toolSendMessage(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ReceiveIDType string `json:"receive_id_type"`
		ReceiveID     string `json:"receive_id"`
		Text          string `json:"text"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	if strings.TrimSpace(in.ReceiveID) == "" || strings.TrimSpace(in.Text) == "" {
		return piruntime.ToolResult{}, errors.New("receive_id and text are required")
	}
	tok, err := r.tenantToken(ctx)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	contentJSON, err := json.Marshal(map[string]string{"text": in.Text})
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	msgID, err := r.client.SendMessage(ctx, tok, in.ReceiveIDType, strings.TrimSpace(in.ReceiveID), "text", string(contentJSON))
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(map[string]string{"message_id": msgID})
}

func (r *Runtime) toolReplyMessage(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		MessageID     string `json:"message_id"`
		Text          string `json:"text"`
		ReplyInThread bool   `json:"reply_in_thread"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	if strings.TrimSpace(in.MessageID) == "" || strings.TrimSpace(in.Text) == "" {
		return piruntime.ToolResult{}, errors.New("message_id and text are required")
	}
	tok, err := r.tenantToken(ctx)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	contentJSON, err := json.Marshal(map[string]string{"text": in.Text})
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	msgID, err := r.client.ReplyMessage(ctx, tok, in.MessageID, "text", string(contentJSON), in.ReplyInThread)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(map[string]string{"message_id": msgID})
}

func (r *Runtime) toolSendCard(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ReceiveIDType string `json:"receive_id_type"`
		ReceiveID     string `json:"receive_id"`
		Title         string `json:"title"`
		Body          string `json:"body"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	if strings.TrimSpace(in.ReceiveID) == "" || strings.TrimSpace(in.Body) == "" {
		return piruntime.ToolResult{}, errors.New("receive_id and body are required")
	}
	tok, err := r.tenantToken(ctx)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	cardJSON, err := BuildReplyCard(in.Title, in.Body, nil)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	msgID, err := r.client.SendMessage(ctx, tok, in.ReceiveIDType, strings.TrimSpace(in.ReceiveID), "interactive", cardJSON)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(map[string]string{"message_id": msgID})
}

func (r *Runtime) toolListChats(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		PageSize int `json:"page_size"`
	}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &in); err != nil {
			return piruntime.ToolResult{}, err
		}
	}
	tok, err := r.tenantToken(ctx)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	chats, err := r.client.ListChats(ctx, tok, in.PageSize)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonResult(chats)
}

func (r *Runtime) toolListMessages(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ChatID   string `json:"chat_id"`
		PageSize int    `json:"page_size"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	tok, err := r.tenantToken(ctx)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	msgs, err := r.client.ListMessages(ctx, tok, strings.TrimSpace(in.ChatID), in.PageSize)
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
		ChatID   string `json:"chat_id"`
		ThreadID string `json:"thread_id"`
	}
	if err := json.Unmarshal(call.Input, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	chatID := strings.TrimSpace(in.ChatID)
	sid := strings.TrimSpace(call.SessionID)
	if chatID == "" || sid == "" {
		return piruntime.ToolResult{}, errors.New("chat_id and session_id are required")
	}
	route := bridgeindex.IMRoute{
		PluginID:  r.spec.PluginID,
		ChatID:    chatID,
		ThreadID:  strings.TrimSpace(in.ThreadID),
		SessionID: sid,
		ProjectID: strings.TrimSpace(call.ProjectID),
	}
	if err := r.cfg.BridgeIndex.PutIMRoute(route); err != nil {
		return piruntime.ToolResult{}, err
	}
	if r.cfg.OnSessionRouteBound != nil {
		r.cfg.OnSessionRouteBound(sid, r.spec.PluginID)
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
