package feishulark

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/ws"
	"github.com/coder/websocket"
)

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
	appID, appSecret, ok := r.credentials()
	if !ok {
		r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED, "", "")
		return false
	}
	ep, err := r.client.FetchWSEndpoint(ctx, appID, appSecret)
	if err != nil {
		r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_ERROR, "", err.Error())
		return false
	}
	conn, _, err := ws.Dial(ctx, ep.URL, nil, r.client.HTTPClient.Transport)
	if err != nil {
		r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_ERROR, "", err.Error())
		return false
	}
	defer func() {
		if cErr := conn.CloseNow(); cErr != nil {
			slog.Debug("feishulark ws close error", "pluginId", r.spec.PluginID, "err", cErr)
		}
	}()

	r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED, appID, "")
	pingInterval := resolvePingInterval(ep.ClientConfig.PingInterval)
	sessionCtx, cancel := context.WithCancel(ctx)
	pingDone := make(chan struct{})
	go func() {
		defer close(pingDone)
		r.runPingLoop(sessionCtx, conn, pingInterval)
	}()
	defer func() {
		cancel()
		<-pingDone
	}()

	for {
		kind, payload, err := conn.Read(sessionCtx)
		if err != nil {
			if ctx.Err() == nil {
				r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED, appID, err.Error())
			}
			return true
		}
		if kind != websocket.MessageBinary {
			continue
		}
		pbFrame, err := UnmarshalPbbp2Frame(payload)
		if err != nil {
			continue
		}
		r.handlePbbp2Frame(sessionCtx, conn, pbFrame)
	}
}

func resolvePingInterval(seconds int) time.Duration {
	if seconds <= 0 {
		return 60 * time.Second
	}
	d := time.Duration(seconds) * time.Second
	if d < 5*time.Second {
		return 5 * time.Second
	}
	if d > 120*time.Second {
		return 120 * time.Second
	}
	return d
}

func (r *Runtime) runPingLoop(ctx context.Context, conn *websocket.Conn, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			pingBytes := MarshalPbbp2Frame(Pbbp2Frame{
				Method:  FrameMethodControl,
				Headers: []Pbbp2Header{{Key: HeaderType, Value: MessageTypePing}},
			})
			if err := conn.Write(ctx, websocket.MessageBinary, pingBytes); err != nil {
				slog.Debug("feishulark ws ping failed", "pluginId", r.spec.PluginID, "err", err)
				return
			}
		}
	}
}

func (r *Runtime) handlePbbp2Frame(ctx context.Context, conn *websocket.Conn, frame Pbbp2Frame) {
	if frame.Method == FrameMethodControl {
		if frame.HeaderValue(HeaderType) == MessageTypePing {
			pongBytes := MarshalPbbp2Frame(Pbbp2Frame{
				SeqID:   frame.SeqID,
				LogID:   frame.LogID,
				Service: frame.Service,
				Method:  FrameMethodControl,
				Headers: []Pbbp2Header{{Key: HeaderType, Value: MessageTypePong}},
			})
			if err := conn.Write(ctx, websocket.MessageBinary, pongBytes); err != nil {
				slog.Debug("feishulark ws pong failed", "pluginId", r.spec.PluginID, "err", err)
			}
		}
		return
	}
	if frame.Method != FrameMethodData {
		return
	}
	r.sendDataAck(ctx, conn, frame)
	msgType := frame.HeaderValue(HeaderType)
	switch msgType {
	case MessageTypeCard:
		r.handleCardPayload(ctx, frame.Payload)
	case MessageTypeEvent, "":
		r.handleEventPayload(ctx, frame.Payload)
	}
}

func (r *Runtime) sendDataAck(ctx context.Context, conn *websocket.Conn, frame Pbbp2Frame) {
	ackPayload := []byte(`{"code":200}`)
	headers := append([]Pbbp2Header(nil), frame.Headers...)
	headers = append(headers, Pbbp2Header{Key: HeaderBizRT, Value: "1"})
	ackBytes := MarshalPbbp2Frame(Pbbp2Frame{
		SeqID:    frame.SeqID,
		LogID:    frame.LogID,
		Service:  frame.Service,
		Method:   FrameMethodData,
		Headers:  headers,
		Payload:  ackPayload,
		LogIDNew: frame.LogIDNew,
	})
	if err := conn.Write(ctx, websocket.MessageBinary, ackBytes); err != nil {
		slog.Debug("feishulark ws ack failed", "pluginId", r.spec.PluginID, "err", err)
	}
}

type inboundEnvelope struct {
	Schema string `json:"schema"`
	Header struct {
		EventID   string `json:"event_id"`
		EventType string `json:"event_type"`
	} `json:"header"`
	Event json.RawMessage `json:"event"`
}

type messageReceiveEvent struct {
	Sender struct {
		SenderType string `json:"sender_type"`
		SenderID   struct {
			OpenID string `json:"open_id"`
			UserID string `json:"user_id"`
		} `json:"sender_id"`
	} `json:"sender"`
	Message struct {
		MessageID   string `json:"message_id"`
		RootID      string `json:"root_id"`
		ParentID    string `json:"parent_id"`
		ChatID      string `json:"chat_id"`
		ChatType    string `json:"chat_type"`
		MessageType string `json:"message_type"`
		Content     string `json:"content"`
	} `json:"message"`
}

func (r *Runtime) handleEventPayload(ctx context.Context, payload []byte) {
	var env inboundEnvelope
	if err := json.Unmarshal(payload, &env); err != nil {
		return
	}
	if env.Header.EventType != "im.message.receive_v1" {
		return
	}
	var msgEv messageReceiveEvent
	if err := json.Unmarshal(env.Event, &msgEv); err != nil {
		return
	}
	if strings.EqualFold(msgEv.Sender.SenderType, "app") {
		return
	}
	senderID := fallbackTitle(msgEv.Sender.SenderID.OpenID, msgEv.Sender.SenderID.UserID)
	chatID := strings.TrimSpace(msgEv.Message.ChatID)
	msgID := strings.TrimSpace(msgEv.Message.MessageID)
	if chatID == "" || msgID == "" || !r.isInboundAllowed(chatID, msgEv.Message.ChatType) {
		return
	}
	text := extractFeishuTextContent(msgEv.Message.MessageType, msgEv.Message.Content)
	if text == "" || r.cfg.OnInboundEvent == nil {
		return
	}
	threadID := fallbackTitle(msgEv.Message.RootID, msgID)
	if err := r.cfg.OnInboundEvent(ctx, plugins.IMInboundEvent{
		PluginID:         r.spec.PluginID,
		ChatID:           chatID,
		ThreadID:         threadID,
		MessageID:        msgID,
		ReplyToMessageID: strings.TrimSpace(msgEv.Message.ParentID),
		SenderID:         senderID,
		Text:             text,
	}); err != nil {
		slog.Debug("feishulark inbound dispatch failed", "pluginId", r.spec.PluginID, "err", err)
	}
}

func (r *Runtime) handleCardPayload(ctx context.Context, payload []byte) {
	var body struct {
		Operator struct {
			OpenID string `json:"open_id"`
			UserID string `json:"user_id"`
		} `json:"operator"`
		OpenID        string `json:"open_id"`
		OpenChatID    string `json:"open_chat_id"`
		OpenMessageID string `json:"open_message_id"`
		Action        struct {
			Value struct {
				Nonce    string `json:"nonce"`
				Action   string `json:"action"`
				TargetID string `json:"targetId"`
				Decision string `json:"decision"`
			} `json:"value"`
		} `json:"action"`
	}
	if err := json.Unmarshal(payload, &body); err != nil {
		return
	}
	actor := fallbackTitle(fallbackTitle(body.Operator.OpenID, body.Operator.UserID), body.OpenID)
	targetID := strings.TrimSpace(body.Action.Value.TargetID)
	decision := strings.ToLower(strings.TrimSpace(body.Action.Value.Decision))
	if targetID != "" && decision != "" && r.cfg.OnIMCardAction != nil {
		if err := r.cfg.OnIMCardAction(ctx, plugins.IMCardActionEvent{
			PluginID:  r.spec.PluginID,
			ChatID:    fallbackTitle(body.OpenChatID, r.defaultChatID()),
			TargetID:  targetID,
			Decision:  decision,
			Actor:     actor,
			MessageID: strings.TrimSpace(body.OpenMessageID),
		}); err != nil {
			slog.Debug("feishulark im card action failed", "pluginId", r.spec.PluginID, "err", err)
		}
		return
	}
	nonce := strings.TrimSpace(body.Action.Value.Nonce)
	if nonce == "" || r.cfg.BridgeIndex == nil {
		return
	}
	consumed, err := r.cfg.BridgeIndex.ConsumeCardNonce(nonce, actor)
	if err != nil {
		slog.Debug("feishulark card nonce rejected", "pluginId", r.spec.PluginID, "err", err)
		return
	}
	if r.cfg.OnCardAction != nil {
		r.cfg.OnCardAction(consumed, body.Action.Value.Action)
	}
}

func extractFeishuTextContent(msgType, rawContent string) string {
	trimmed := strings.TrimSpace(rawContent)
	if trimmed == "" {
		return ""
	}
	if msgType == "text" {
		var body struct {
			Text string `json:"text"`
		}
		if err := json.Unmarshal([]byte(trimmed), &body); err == nil {
			return strings.TrimSpace(body.Text)
		}
	}
	return trimmed
}

func (r *Runtime) isInboundAllowed(chatID, chatType string) bool {
	r.mu.RLock()
	dmPolicy := strings.TrimSpace(r.config["dm_policy"])
	allowRaw := strings.TrimSpace(r.config["allow_chat_ids"])
	r.mu.RUnlock()

	if strings.EqualFold(chatType, "p2p") && strings.EqualFold(dmPolicy, "closed") {
		return false
	}
	if allowRaw == "" {
		return true
	}
	for part := range strings.SplitSeq(allowRaw, ",") {
		if strings.TrimSpace(part) == chatID {
			return true
		}
	}
	return false
}
