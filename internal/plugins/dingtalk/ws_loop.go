package dingtalk

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"regexp"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/ws"
	"github.com/coder/websocket"
)

var (
	errReconnectRequested = errors.New("dingtalk peer requested reconnect")
	dingMentionRE         = regexp.MustCompile(`@(?:Solir|SkyBot)\b\s*`)
)

type streamFrame struct {
	SpecVersion string `json:"specVersion"`
	Type        string `json:"type"`
	Headers     struct {
		Topic     string `json:"topic"`
		MessageID string `json:"messageId"`
	} `json:"headers"`
	Data json.RawMessage `json:"data"`
}

func (r *Runtime) runWSLoop(ctx context.Context) {
	backoff := time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		wasConnected := r.runWSSession(ctx)
		if ctx.Err() != nil {
			return
		}
		if wasConnected {
			backoff = time.Second
		}
		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		if backoff < 30*time.Second {
			backoff *= 2
		}
	}
}

func (r *Runtime) runWSSession(ctx context.Context) bool {
	clientID, clientSecret, ok := r.credentials()
	if !ok {
		r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED, "", "")
		return false
	}
	wsURL, err := r.client.OpenStreamConnection(ctx, clientID, clientSecret)
	if err != nil {
		r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_ERROR, clientID, err.Error())
		return false
	}
	conn, _, err := ws.Dial(ctx, wsURL, nil, r.client.HTTPClient.Transport)
	if err != nil {
		r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_ERROR, clientID, err.Error())
		return false
	}
	defer func() {
		if cErr := conn.CloseNow(); cErr != nil {
			slog.Debug("dingtalk ws close error", "err", cErr)
		}
	}()

	r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED, clientID, "")
	for {
		kind, raw, err := conn.Read(ctx)
		if err != nil {
			if ctx.Err() == nil {
				r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED, clientID, err.Error())
			}
			return true
		}
		if kind != websocket.MessageText {
			continue
		}

		if fErr := r.handleStreamFrame(ctx, conn, raw); errors.Is(fErr, errReconnectRequested) {
			return true
		}
	}
}

func (r *Runtime) handleStreamFrame(ctx context.Context, conn *websocket.Conn, payload []byte) error {
	var frame streamFrame
	if err := json.Unmarshal(payload, &frame); err != nil {
		return err
	}
	if strings.EqualFold(frame.Type, "SYSTEM") {
		return handleSystemFrame(ctx, conn, frame)
	}
	dataBytes := unwrapJSONPayload(frame.Data)
	if ev, ok := parseCardAction(frame.Headers.MessageID, r.defaultChatID(), dataBytes); ok {
		var actionErr error
		if r.cfg.OnIMCardAction != nil {
			actionErr = r.cfg.OnIMCardAction(ctx, ev)
		}
		return writeStreamAck(ctx, conn, frame.Headers.MessageID, actionErr)
	}
	if err := writeStreamAck(ctx, conn, frame.Headers.MessageID, nil); err != nil {
		return err
	}
	ev, ok := parseInboundEvent(frame.Headers.MessageID, r.defaultChatID(), dataBytes)
	if !ok || !r.isInboundAllowed(ev.ChatID) || r.cfg.OnInboundEvent == nil {
		return nil
	}
	if err := r.cfg.OnInboundEvent(ctx, ev); err != nil {
		slog.Debug("dingtalk inbound dispatch failed", "err", err)
	}
	return nil
}

func handleSystemFrame(ctx context.Context, conn *websocket.Conn, frame streamFrame) error {
	if strings.EqualFold(frame.Headers.Topic, "disconnect") {
		return errReconnectRequested
	}
	if strings.EqualFold(frame.Headers.Topic, "ping") {
		return writePingAck(ctx, conn, frame.Headers.MessageID, string(unwrapJSONPayload(frame.Data)))
	}
	return nil
}

func parseCardAction(msgID, defaultChatID string, data []byte) (plugins.IMCardActionEvent, bool) {
	var d struct {
		ConversationID  string `json:"conversationId"`
		OpenConvID      string `json:"openConversationId"`
		UserID          string `json:"userId"`
		SenderNick      string `json:"senderNick"`
		ActionURL       string `json:"actionURL"`
		TaskID          string `json:"taskId"`
		Decision        string `json:"decision"`
		Comment         string `json:"comment"`
		CardPrivateData *struct {
			Params map[string]string `json:"params"`
		} `json:"cardPrivateData"`
	}
	if err := json.Unmarshal(data, &d); err != nil {
		return plugins.IMCardActionEvent{}, false
	}
	targetID, decision := parseActionURL(d.ActionURL)
	comment := strings.TrimSpace(d.Comment)
	if targetID == "" {
		targetID = strings.TrimSpace(d.TaskID)
	}
	if decision == "" {
		decision = normalizeDecision(d.Decision)
	}
	if d.CardPrivateData != nil && len(d.CardPrivateData.Params) > 0 {
		targetID = firstNonEmpty(d.CardPrivateData.Params["taskId"], d.CardPrivateData.Params["approvalId"], targetID)
		decision = firstNonEmpty(normalizeDecision(d.CardPrivateData.Params["decision"]), decision)
		comment = firstNonEmpty(d.CardPrivateData.Params["comment"], comment)
	}
	if targetID == "" || decision == "" {
		return plugins.IMCardActionEvent{}, false
	}
	return plugins.IMCardActionEvent{
		PluginID:   PluginID,
		ChatID:     firstNonEmpty(d.OpenConvID, d.ConversationID, defaultChatID),
		TargetID:   targetID,
		Decision:   decision,
		Actor:      firstNonEmpty(d.SenderNick, d.UserID, "dingtalk-user"),
		Comment:    comment,
		EnvelopeID: msgID,
		MessageID:  msgID,
	}, true
}

func parseInboundEvent(msgID, defaultChatID string, data []byte) (plugins.IMInboundEvent, bool) {
	var d struct {
		ConversationID   string          `json:"conversationId"`
		ConversationType string          `json:"conversationType"`
		MsgID            string          `json:"msgId"`
		SenderNick       string          `json:"senderNick"`
		SenderStaffID    string          `json:"senderStaffId"`
		Text             json.RawMessage `json:"text"`
		Message          string          `json:"message"`
	}
	if err := json.Unmarshal(data, &d); err != nil {
		return plugins.IMInboundEvent{}, false
	}
	content := strings.TrimSpace(dingMentionRE.ReplaceAllString(extractText(d.Text, d.Message), ""))
	if content == "" {
		return plugins.IMInboundEvent{}, false
	}
	chatID := firstNonEmpty(d.ConversationID, defaultChatID)
	resolvedMsgID := firstNonEmpty(d.MsgID, msgID)
	if chatID == "" || resolvedMsgID == "" {
		return plugins.IMInboundEvent{}, false
	}
	return plugins.IMInboundEvent{
		PluginID:  PluginID,
		ChatID:    chatID,
		ThreadID:  resolvedMsgID,
		MessageID: resolvedMsgID,
		SenderID:  firstNonEmpty(d.SenderStaffID, d.SenderNick, "dingtalk-user"),
		Text:      content,
	}, true
}

func extractText(raw json.RawMessage, fallback string) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed != "" && trimmed != "null" {
		var obj struct {
			Content string `json:"content"`
		}
		if json.Unmarshal(raw, &obj) == nil && strings.TrimSpace(obj.Content) != "" {
			return strings.TrimSpace(obj.Content)
		}
		var str string
		if json.Unmarshal(raw, &str) == nil && strings.TrimSpace(str) != "" {
			return strings.TrimSpace(str)
		}
	}
	return strings.TrimSpace(fallback)
}

func parseActionURL(raw string) (string, string) {
	trimmed := strings.TrimSpace(raw)
	if rest, ok := strings.CutPrefix(trimmed, "solir://approve/"); ok {
		return strings.TrimSpace(rest), "approved"
	}
	if rest, ok := strings.CutPrefix(trimmed, "solir://reject/"); ok {
		return strings.TrimSpace(rest), "rejected"
	}
	return "", ""
}

func normalizeDecision(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "approve", "approved", "allow", "yes", "ok":
		return "approved"
	case "reject", "rejected", "deny", "no":
		return "rejected"
	default:
		return ""
	}
}

func unwrapJSONPayload(raw json.RawMessage) []byte {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return nil
	}
	var asString string
	if json.Unmarshal(raw, &asString) == nil {
		return []byte(asString)
	}
	return raw
}

func writePingAck(ctx context.Context, conn *websocket.Conn, msgID, echoData string) error {
	raw, err := json.Marshal(map[string]any{
		"code": 200,
		"headers": map[string]string{
			"contentType": "application/json",
			"messageId":   msgID,
		},
		"message": "OK",
		"data":    echoData,
	})
	if err != nil {
		return err
	}
	return conn.Write(ctx, websocket.MessageText, raw)
}

func writeStreamAck(ctx context.Context, conn *websocket.Conn, msgID string, actionErr error) error {
	code := 200
	msg := "OK"
	dataStr := `{"status":"SUCCESS"}`
	if actionErr != nil {
		code = 403
		msg = actionErr.Error()
		if encoded, err := json.Marshal(map[string]string{"status": "REFUSED", "error": actionErr.Error()}); err == nil {
			dataStr = string(encoded)
		}
	}
	raw, err := json.Marshal(map[string]any{
		"code": code,
		"headers": map[string]string{
			"contentType": "application/json",
			"messageId":   msgID,
		},
		"message": msg,
		"data":    dataStr,
	})
	if err != nil {
		return err
	}
	return conn.Write(ctx, websocket.MessageText, raw)
}

func (r *Runtime) isInboundAllowed(chatID string) bool {
	r.mu.RLock()
	dmPolicy := strings.TrimSpace(r.config["dm_policy"])
	r.mu.RUnlock()
	if strings.EqualFold(dmPolicy, "closed") && strings.TrimSpace(chatID) == "" {
		return false
	}
	return true
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}
