package feishulark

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
	nameLabel := r.spec.DisplayName
	return []plugins.PluginToolSpec{
		im.ToolSpec(r.spec.PluginID, r.spec.ToolPrefix+"send_message", "Send a text message to a "+nameLabel+" chat_id or open_id.", plugins.ToolRiskConfirm, []string{"receive_id", "text"}, map[string]any{
			"receive_id_type": map[string]any{"type": "string", "description": "chat_id, open_id, or user_id"},
			"receive_id":      map[string]any{"type": "string"},
			"text":            map[string]any{"type": "string"},
		}),
		im.ToolSpec(r.spec.PluginID, r.spec.ToolPrefix+"reply_message", "Reply to a specific "+nameLabel+" message ID, optionally inside its thread.", plugins.ToolRiskConfirm, []string{"message_id", "text"}, map[string]any{
			"message_id":      map[string]any{"type": "string"},
			"text":            map[string]any{"type": "string"},
			"reply_in_thread": map[string]any{"type": "boolean"},
		}),
		im.ToolSpec(r.spec.PluginID, r.spec.ToolPrefix+"send_card", "Send an interactive CardKit 2.0 markdown summary card to a "+nameLabel+" chat.", plugins.ToolRiskConfirm, []string{"receive_id", "body"}, map[string]any{
			"receive_id_type": map[string]any{"type": "string"},
			"receive_id":      map[string]any{"type": "string"},
			"title":           map[string]any{"type": "string"},
			"body":            map[string]any{"type": "string"},
		}),
		im.ToolSpec(r.spec.PluginID, r.spec.ToolPrefix+"list_chats", "List accessible "+nameLabel+" chats/groups for the configured bot.", plugins.ToolRiskRead, nil, map[string]any{
			"page_size": map[string]any{"type": "integer"},
		}),
		im.ToolSpec(r.spec.PluginID, r.spec.ToolPrefix+"list_messages", "List recent messages inside a "+nameLabel+" chat.", plugins.ToolRiskRead, []string{"chat_id"}, map[string]any{
			"chat_id":   map[string]any{"type": "string"},
			"page_size": map[string]any{"type": "integer"},
		}),
		im.ToolSpec(r.spec.PluginID, r.spec.ToolPrefix+"bind_session_route", "Bind a "+nameLabel+" chat/thread return route to the active Solir session.", plugins.ToolRiskRead, []string{"chat_id"}, map[string]any{
			"chat_id":   map[string]any{"type": "string"},
			"thread_id": map[string]any{"type": "string"},
		}),
	}
}

func (r *Runtime) InvokeTool(ctx context.Context, call plugins.PluginToolCall) (mcp.ToolResult, error) {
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
		return r.session.BindThread(call, r.cfg.BridgeIndex, r.cfg.OnSessionRouteBound)
	default:
		return mcp.ToolResult{}, errors.New("unknown feishu/lark tool: " + call.ToolName)
	}
}

func (r *Runtime) textContent(ctx context.Context, text string) (string, []byte, error) {
	tok, err := r.tenantToken(ctx)
	if err != nil {
		return "", nil, err
	}
	body, err := json.Marshal(map[string]string{"text": text})
	return tok, body, err
}

func (r *Runtime) toolSendMessage(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		ReceiveIDType string `json:"receive_id_type"`
		ReceiveID     string `json:"receive_id"`
		Text          string `json:"text"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	if strings.TrimSpace(in.ReceiveID) == "" || strings.TrimSpace(in.Text) == "" {
		return mcp.ToolResult{}, errors.New("receive_id and text are required")
	}
	tok, contentJSON, err := r.textContent(ctx, in.Text)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	msgID, err := r.cfg.Client.SendMessage(ctx, tok, in.ReceiveIDType, strings.TrimSpace(in.ReceiveID), "text", string(contentJSON))
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(map[string]string{"message_id": msgID})
}

func (r *Runtime) toolReplyMessage(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		MessageID     string `json:"message_id"`
		Text          string `json:"text"`
		ReplyInThread bool   `json:"reply_in_thread"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	if strings.TrimSpace(in.MessageID) == "" || strings.TrimSpace(in.Text) == "" {
		return mcp.ToolResult{}, errors.New("message_id and text are required")
	}
	tok, contentJSON, err := r.textContent(ctx, in.Text)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	msgID, err := r.cfg.Client.ReplyMessage(ctx, tok, in.MessageID, "text", string(contentJSON), in.ReplyInThread)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(map[string]string{"message_id": msgID})
}

func (r *Runtime) toolSendCard(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		ReceiveIDType string `json:"receive_id_type"`
		ReceiveID     string `json:"receive_id"`
		Title         string `json:"title"`
		Body          string `json:"body"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	if strings.TrimSpace(in.ReceiveID) == "" || strings.TrimSpace(in.Body) == "" {
		return mcp.ToolResult{}, errors.New("receive_id and body are required")
	}
	tok, err := r.tenantToken(ctx)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	cardJSON, err := BuildReplyCard(in.Title, in.Body, nil)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	msgID, err := r.cfg.Client.SendMessage(ctx, tok, in.ReceiveIDType, strings.TrimSpace(in.ReceiveID), "interactive", cardJSON)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(map[string]string{"message_id": msgID})
}

func (r *Runtime) toolListChats(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		PageSize int `json:"page_size"`
	}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &in); err != nil {
			return mcp.ToolResult{}, err
		}
	}
	tok, err := r.tenantToken(ctx)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	chats, err := r.cfg.Client.ListChats(ctx, tok, in.PageSize)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(chats)
}

func (r *Runtime) toolListMessages(ctx context.Context, raw json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		ChatID   string `json:"chat_id"`
		PageSize int    `json:"page_size"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return mcp.ToolResult{}, err
	}
	tok, err := r.tenantToken(ctx)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	msgs, err := r.cfg.Client.ListMessages(ctx, tok, strings.TrimSpace(in.ChatID), in.PageSize)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return plugins.JSONToolResult(msgs)
}
