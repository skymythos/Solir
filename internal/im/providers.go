package im

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	defaultFeishuBase   = "https://open.feishu.cn"
	defaultSlackBase    = "https://slack.com"
	defaultDingTalkBase = "https://api.dingtalk.com"
)

func (m *Manager) negotiateEndpoint(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
) (string, http.Header, error) {
	switch cfg.Provider {
	case ProviderFeishu:
		return m.negotiateFeishuWS(ctx, cfg, creds)
	case ProviderSlack:
		return m.negotiateSlackWS(ctx, cfg, creds)
	case ProviderDingTalk:
		return m.negotiateDingTalkWS(ctx, cfg, creds)
	default:
		return "", nil, fmt.Errorf("unsupported provider %q", cfg.Provider)
	}
}

func (m *Manager) serveWSFrames(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	conn *WSConn,
) error {
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		_, payload, err := conn.ReadMessage(ctx)
		if err != nil {
			return err
		}
		if len(bytes.TrimSpace(payload)) == 0 {
			continue
		}
		if handleErr := m.dispatchProviderFrame(ctx, cfg, creds, conn, payload); handleErr != nil {
			if errors.Is(handleErr, errIMReconnectRequested) {
				return handleErr
			}
			slog.Debug("im frame handler error", "provider", cfg.Provider, "channelId", cfg.ID, "err", handleErr)
		}
	}
}

func (m *Manager) dispatchProviderFrame(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	conn *WSConn,
	payload []byte,
) error {
	switch cfg.Provider {
	case ProviderFeishu:
		return m.handleFeishuFrame(ctx, cfg, creds, conn, payload)
	case ProviderSlack:
		return m.handleSlackFrame(ctx, cfg, creds, conn, payload)
	case ProviderDingTalk:
		return m.handleDingTalkFrame(ctx, cfg, creds, conn, payload)
	default:
		return nil
	}
}

func (m *Manager) pushLocalizedCard(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	chatID string,
	card LocalizedApprovalCard,
) error {
	switch cfg.Provider {
	case ProviderFeishu:
		return m.sendFeishuCard(ctx, cfg, creds, chatID, card)
	case ProviderSlack:
		return m.sendSlackCard(ctx, cfg, creds, chatID, card)
	case ProviderDingTalk:
		return m.sendDingTalkCard(ctx, cfg, creds, chatID, card)
	default:
		return fmt.Errorf("unsupported provider %q", cfg.Provider)
	}
}

func (m *Manager) pushTextReply(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	chatID string,
	text string,
) error {
	switch cfg.Provider {
	case ProviderFeishu:
		return m.sendFeishuText(ctx, cfg, creds, chatID, text)
	case ProviderSlack:
		return m.sendSlackText(ctx, cfg, creds, chatID, text)
	case ProviderDingTalk:
		return m.sendDingTalkText(ctx, cfg, creds, chatID, text)
	default:
		return fmt.Errorf("unsupported provider %q", cfg.Provider)
	}
}

func (m *Manager) negotiateFeishuWS(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
) (string, http.Header, error) {
	endpoint := providerEndpointURL(cfg, defaultFeishuBase, "/callback/ws/endpoint")
	body := map[string]string{
		"AppID":     cfg.AppID,
		"AppSecret": creds.Primary,
	}
	headers := http.Header{"locale": []string{"en"}}
	raw, err := m.postJSON(ctx, endpoint, headers, body)
	if err != nil {
		return "", nil, err
	}
	var resp struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		URL  string `json:"url"`
		Data struct {
			URL      string `json:"URL"`
			LowerURL string `json:"url"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return "", nil, fmt.Errorf("decode feishu ws endpoint: %w", err)
	}
	if resp.Code != 0 {
		return "", nil, fmt.Errorf("feishu ws endpoint error %d: %s", resp.Code, resp.Msg)
	}
	wsURL := firstNonEmpty(resp.Data.URL, resp.Data.LowerURL, resp.URL)
	if wsURL == "" {
		return "", nil, errors.New("feishu ws endpoint returned empty url")
	}
	return wsURL, nil, nil
}

type feishuWSFrame struct {
	Type          string `json:"type"`
	OpenChatID    string `json:"open_chat_id"`
	OpenMessageID string `json:"open_message_id"`
	TaskID        string `json:"taskId"`
	Decision      string `json:"decision"`
	Comment       string `json:"comment"`
	Actor         string `json:"actor"`
	Sender        string `json:"sender"`
	Room          string `json:"room"`
	Text          string `json:"text"`
	Header        *struct {
		EventID   string `json:"event_id"`
		EventType string `json:"event_type"`
	} `json:"header"`
	Action   *webhookAction   `json:"action"`
	Operator *webhookOperator `json:"operator"`
	Event    *struct {
		Operator *webhookOperator `json:"operator"`
		Action   *webhookAction   `json:"action"`
		Context  *struct {
			OpenChatID    string `json:"open_chat_id"`
			OpenMessageID string `json:"open_message_id"`
		} `json:"context"`
		Sender *struct {
			SenderID *struct {
				OpenID string `json:"open_id"`
			} `json:"sender_id"`
		} `json:"sender"`
		Message *struct {
			ChatID    string `json:"chat_id"`
			MessageID string `json:"message_id"`
			Content   string `json:"content"`
		} `json:"message"`
	} `json:"event"`
}

func (m *Manager) handleFeishuFrame(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	conn *WSConn,
	payload []byte,
) error {
	var frame feishuWSFrame
	if err := json.Unmarshal(payload, &frame); err != nil {
		return err
	}
	if strings.EqualFold(frame.Type, "ping") {
		return conn.WriteText(ctx, []byte(`{"type":"pong"}`))
	}
	if ev, ok := parseFeishuCardAction(cfg, &frame); ok {
		actionErr := m.dispatchCardAction(ctx, ev)
		ackErr := writeFeishuCardAck(ctx, conn, ev.EnvelopeID, actionErr)
		m.sendCardActionFeedback(ctx, cfg, creds, ev, actionErr)
		return ackErr
	}
	msg, chatID, ok := parseFeishuInbound(cfg, &frame)
	if !ok {
		return nil
	}
	reply, err := m.dispatchInbound(ctx, msg)
	if err != nil {
		return err
	}
	if strings.TrimSpace(reply) != "" && chatID != "" {
		return m.sendFeishuText(ctx, cfg, creds, chatID, reply)
	}
	return nil
}

func parseFeishuCardAction(cfg ChannelConfig, frame *feishuWSFrame) (CardActionEvent, bool) {
	action := frame.Action
	operator := frame.Operator
	chatID := frame.OpenChatID
	msgID := frame.OpenMessageID
	eventID := ""
	if frame.Header != nil {
		eventID = frame.Header.EventID
	}
	if frame.Event != nil {
		if frame.Event.Action != nil {
			action = frame.Event.Action
		}
		if frame.Event.Operator != nil {
			operator = frame.Event.Operator
		}
		if frame.Event.Context != nil {
			chatID = firstNonEmpty(frame.Event.Context.OpenChatID, chatID)
			msgID = firstNonEmpty(frame.Event.Context.OpenMessageID, msgID)
		}
	}
	targetID, decision, comment := extractActionFields(action, frame.TaskID, frame.Decision, frame.Comment)
	if targetID == "" || decision == "" {
		return CardActionEvent{}, false
	}
	actor := frame.Actor
	if operator != nil {
		actor = firstNonEmpty(operator.Name, operator.OpenID, actor)
	}
	return CardActionEvent{
		ChannelID:  cfg.ID,
		Provider:   ProviderFeishu,
		ChatID:     firstNonEmpty(chatID, cfg.DefaultChatID),
		ProjectID:  cfg.DefaultProjectID,
		TargetID:   targetID,
		Decision:   decision,
		Actor:      fallbackStr(actor, "feishu-user"),
		Comment:    comment,
		EnvelopeID: eventID,
		MessageID:  msgID,
	}, true
}

func extractActionFields(action *webhookAction, rawTask, rawDecision, rawComment string) (string, string, string) {
	targetID := strings.TrimSpace(rawTask)
	decision := strings.TrimSpace(rawDecision)
	comment := strings.TrimSpace(rawComment)
	if action != nil && len(action.Value) > 0 {
		targetID = firstNonEmpty(action.Value["taskId"], action.Value["approvalId"], action.Value["gateId"], targetID)
		decision = firstNonEmpty(action.Value["decision"], decision)
		comment = firstNonEmpty(action.Value["comment"], comment)
	}
	return targetID, normalizeDecision(decision), comment
}

func parseFeishuInbound(cfg ChannelConfig, frame *feishuWSFrame) (InboundMessage, string, bool) {
	text := strings.TrimSpace(frame.Text)
	chatID := firstNonEmpty(frame.OpenChatID, frame.Room, cfg.DefaultChatID)
	sender := strings.TrimSpace(frame.Sender)
	if frame.Event != nil && frame.Event.Message != nil {
		chatID = firstNonEmpty(frame.Event.Message.ChatID, chatID)
		text = extractFeishuMessageText(frame.Event.Message.Content, text)
	}
	if frame.Event != nil && frame.Event.Sender != nil && frame.Event.Sender.SenderID != nil {
		sender = firstNonEmpty(frame.Event.Sender.SenderID.OpenID, sender)
	}
	cleaned := stripMention(text)
	if cleaned == "" {
		return InboundMessage{}, "", false
	}
	return InboundMessage{
		Channel: ProviderFeishu,
		Sender:  fallbackStr(sender, "feishu-user"),
		Room:    chatID,
		Text:    cleaned,
	}, chatID, true
}

func extractFeishuMessageText(rawContent, fallback string) string {
	trimmed := strings.TrimSpace(rawContent)
	if trimmed == "" {
		return fallback
	}
	if strings.HasPrefix(trimmed, "{") {
		var body struct {
			Text string `json:"text"`
		}
		if err := json.Unmarshal([]byte(trimmed), &body); err == nil && strings.TrimSpace(body.Text) != "" {
			return body.Text
		}
	}
	return trimmed
}

func writeFeishuCardAck(ctx context.Context, conn *WSConn, eventID string, actionErr error) error {
	code := 200
	msg := "ok"
	if actionErr != nil {
		code = 403
		msg = actionErr.Error()
	}
	raw, err := json.Marshal(map[string]any{
		"code":     code,
		"event_id": eventID,
		"message":  msg,
	})
	if err != nil {
		return err
	}
	return conn.WriteText(ctx, raw)
}

func (m *Manager) fetchFeishuTenantToken(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
) (string, error) {
	if creds.BotToken != "" {
		return creds.BotToken, nil
	}
	endpoint := providerEndpointURL(cfg, defaultFeishuBase, "/open-apis/auth/v3/tenant_access_token/internal")
	raw, err := m.postJSON(ctx, endpoint, nil, map[string]string{
		"app_id":     cfg.AppID,
		"app_secret": creds.Primary,
	})
	if err != nil {
		return "", err
	}
	var resp struct {
		Code              int    `json:"code"`
		Msg               string `json:"msg"`
		TenantAccessToken string `json:"tenant_access_token"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return "", err
	}
	if resp.Code != 0 || strings.TrimSpace(resp.TenantAccessToken) == "" {
		return "", fmt.Errorf("feishu tenant token error %d: %s", resp.Code, resp.Msg)
	}
	return resp.TenantAccessToken, nil
}

func (m *Manager) sendFeishuCard(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	chatID string,
	card LocalizedApprovalCard,
) error {
	token, err := m.fetchFeishuTenantToken(ctx, cfg, creds)
	if err != nil {
		return err
	}
	cardBody := card.NativePayload["card"]
	if cardBody == nil {
		cardBody = card.NativePayload
	}
	contentBytes, err := json.Marshal(cardBody)
	if err != nil {
		return err
	}
	endpoint := providerEndpointURL(cfg, defaultFeishuBase, "/open-apis/im/v1/messages?receive_id_type=chat_id")
	headers := http.Header{"Authorization": []string{"Bearer " + token}}
	_, err = m.postJSON(ctx, endpoint, headers, map[string]string{
		"receive_id": chatID,
		"msg_type":   "interactive",
		"content":    string(contentBytes),
	})
	return err
}

func (m *Manager) sendFeishuText(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	chatID string,
	text string,
) error {
	token, err := m.fetchFeishuTenantToken(ctx, cfg, creds)
	if err != nil {
		return err
	}
	contentBytes, err := json.Marshal(map[string]string{"text": text})
	if err != nil {
		return err
	}
	endpoint := providerEndpointURL(cfg, defaultFeishuBase, "/open-apis/im/v1/messages?receive_id_type=chat_id")
	headers := http.Header{"Authorization": []string{"Bearer " + token}}
	_, err = m.postJSON(ctx, endpoint, headers, map[string]string{
		"receive_id": chatID,
		"msg_type":   "text",
		"content":    string(contentBytes),
	})
	return err
}

func (m *Manager) negotiateSlackWS(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
) (string, http.Header, error) {
	endpoint := providerEndpointURL(cfg, defaultSlackBase, "/api/apps.connections.open")
	headers := http.Header{
		"Authorization": []string{"Bearer " + creds.Primary},
		"Content-Type":  []string{"application/x-www-form-urlencoded"},
	}
	raw, err := m.postRaw(ctx, endpoint, headers, nil)
	if err != nil {
		return "", nil, err
	}
	var resp struct {
		Ok    bool   `json:"ok"`
		URL   string `json:"url"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return "", nil, fmt.Errorf("decode slack connections.open: %w", err)
	}
	if !resp.Ok || strings.TrimSpace(resp.URL) == "" {
		return "", nil, fmt.Errorf("slack connections.open failed: %s", fallbackStr(resp.Error, "empty url"))
	}
	return strings.TrimSpace(resp.URL), nil, nil
}

type slackSocketEnvelope struct {
	EnvelopeID string          `json:"envelope_id"`
	Type       string          `json:"type"`
	Payload    json.RawMessage `json:"payload"`
}

func (m *Manager) handleSlackFrame(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	conn *WSConn,
	payload []byte,
) error {
	var env slackSocketEnvelope
	if err := json.Unmarshal(payload, &env); err != nil {
		return err
	}
	switch env.Type {
	case "hello":
		return nil
	case "disconnect":
		return errIMReconnectRequested
	case "interactive":
		return m.handleSlackInteractive(ctx, cfg, creds, conn, env)
	case "events_api":
		return m.handleSlackEventsAPI(ctx, cfg, creds, conn, env)
	default:
		return writeSlackEnvelopeAck(ctx, conn, env.EnvelopeID, nil)
	}
}

func (m *Manager) handleSlackInteractive(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	conn *WSConn,
	env slackSocketEnvelope,
) error {
	ev, ok := parseSlackInteractivePayload(cfg, env.EnvelopeID, env.Payload)
	if !ok {
		return writeSlackEnvelopeAck(ctx, conn, env.EnvelopeID, nil)
	}
	actionErr := m.dispatchCardAction(ctx, ev)
	ackPayload := map[string]any{"ok": actionErr == nil}
	if actionErr != nil {
		ackPayload["error"] = actionErr.Error()
	}
	ackErr := writeSlackEnvelopeAck(ctx, conn, env.EnvelopeID, ackPayload)
	m.sendCardActionFeedback(ctx, cfg, creds, ev, actionErr)
	return ackErr
}

func parseSlackInteractivePayload(cfg ChannelConfig, envelopeID string, raw json.RawMessage) (CardActionEvent, bool) {
	var p struct {
		User struct {
			ID       string `json:"id"`
			Username string `json:"username"`
			Name     string `json:"name"`
		} `json:"user"`
		Channel struct {
			ID string `json:"id"`
		} `json:"channel"`
		Message struct {
			TS string `json:"ts"`
		} `json:"message"`
		Actions []struct {
			ActionID string `json:"action_id"`
			Value    string `json:"value"`
		} `json:"actions"`
	}
	if err := json.Unmarshal(raw, &p); err != nil || len(p.Actions) == 0 {
		return CardActionEvent{}, false
	}
	targetID, decision, comment := parseSlackActionValue(p.Actions[0].Value)
	if targetID == "" || decision == "" {
		return CardActionEvent{}, false
	}
	actor := firstNonEmpty(p.User.Name, p.User.Username, p.User.ID, "slack-user")
	return CardActionEvent{
		ChannelID:  cfg.ID,
		Provider:   ProviderSlack,
		ChatID:     firstNonEmpty(p.Channel.ID, cfg.DefaultChatID),
		ProjectID:  cfg.DefaultProjectID,
		TargetID:   targetID,
		Decision:   decision,
		Actor:      actor,
		Comment:    comment,
		EnvelopeID: envelopeID,
		MessageID:  p.Message.TS,
	}, true
}

func parseSlackActionValue(raw string) (string, string, string) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", "", ""
	}
	if strings.HasPrefix(trimmed, "{") {
		var obj struct {
			TaskID     string `json:"taskId"`
			ApprovalID string `json:"approvalId"`
			Decision   string `json:"decision"`
			Comment    string `json:"comment"`
		}
		if err := json.Unmarshal([]byte(trimmed), &obj); err == nil {
			return firstNonEmpty(obj.TaskID, obj.ApprovalID), normalizeDecision(obj.Decision), strings.TrimSpace(obj.Comment)
		}
	}
	idx := strings.LastIndex(trimmed, ":")
	if idx <= 0 || idx >= len(trimmed)-1 {
		return "", "", ""
	}
	return strings.TrimSpace(trimmed[:idx]), normalizeDecision(trimmed[idx+1:]), ""
}

func (m *Manager) handleSlackEventsAPI(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	conn *WSConn,
	env slackSocketEnvelope,
) error {
	if err := writeSlackEnvelopeAck(ctx, conn, env.EnvelopeID, nil); err != nil {
		return err
	}
	var p struct {
		Event struct {
			Type    string `json:"type"`
			User    string `json:"user"`
			BotID   string `json:"bot_id"`
			Channel string `json:"channel"`
			Text    string `json:"text"`
		} `json:"event"`
	}
	if err := json.Unmarshal(env.Payload, &p); err != nil || p.Event.BotID != "" {
		return nil
	}
	text := stripMention(p.Event.Text)
	if text == "" {
		return nil
	}
	chatID := firstNonEmpty(p.Event.Channel, cfg.DefaultChatID)
	reply, err := m.dispatchInbound(ctx, InboundMessage{
		Channel: ProviderSlack,
		Sender:  fallbackStr(p.Event.User, "slack-user"),
		Room:    chatID,
		Text:    text,
	})
	if err != nil {
		return err
	}
	if strings.TrimSpace(reply) != "" && chatID != "" {
		return m.sendSlackText(ctx, cfg, creds, chatID, reply)
	}
	return nil
}

func writeSlackEnvelopeAck(ctx context.Context, conn *WSConn, envelopeID string, payload map[string]any) error {
	if strings.TrimSpace(envelopeID) == "" {
		return nil
	}
	ack := map[string]any{"envelope_id": envelopeID}
	if len(payload) > 0 {
		ack["payload"] = payload
	}
	raw, err := json.Marshal(ack)
	if err != nil {
		return err
	}
	return conn.WriteText(ctx, raw)
}

func (m *Manager) sendSlackCard(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	chatID string,
	card LocalizedApprovalCard,
) error {
	return m.postSlackMessage(ctx, cfg, creds, map[string]any{
		"channel": chatID,
		"text":    card.Title,
		"blocks":  card.NativePayload["blocks"],
	})
}

func (m *Manager) sendSlackText(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	chatID string,
	text string,
) error {
	return m.postSlackMessage(ctx, cfg, creds, map[string]any{
		"channel": chatID,
		"text":    text,
	})
}

func (m *Manager) postSlackMessage(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	body map[string]any,
) error {
	token := firstNonEmpty(creds.BotToken, creds.Primary)
	endpoint := providerEndpointURL(cfg, defaultSlackBase, "/api/chat.postMessage")
	headers := http.Header{"Authorization": []string{"Bearer " + token}}
	raw, err := m.postJSON(ctx, endpoint, headers, body)
	if err != nil {
		return err
	}
	var resp struct {
		Ok    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return err
	}
	if !resp.Ok {
		return fmt.Errorf("slack chat.postMessage failed: %s", fallbackStr(resp.Error, "unknown"))
	}
	return nil
}

func (m *Manager) negotiateDingTalkWS(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
) (string, http.Header, error) {
	endpoint := providerEndpointURL(cfg, defaultDingTalkBase, "/v1.0/gateway/connections/open")
	body := map[string]any{
		"clientId":     cfg.AppID,
		"clientSecret": creds.Primary,
		"subscriptions": []map[string]string{
			{"type": "EVENT", "topic": "*"},
			{"type": "CALLBACK", "topic": "/v1.0/im/bot/messages/get"},
			{"type": "CALLBACK", "topic": "/v1.0/card/instances/callback"},
		},
		"ua": "solir-im-stream/1.0",
	}
	raw, err := m.postJSON(ctx, endpoint, nil, body)
	if err != nil {
		return "", nil, err
	}
	var resp struct {
		Endpoint string `json:"endpoint"`
		Ticket   string `json:"ticket"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return "", nil, fmt.Errorf("decode dingtalk connections/open: %w", err)
	}
	wsURL := strings.TrimSpace(resp.Endpoint)
	if wsURL == "" {
		return "", nil, errors.New("dingtalk connections/open returned empty endpoint")
	}
	if ticket := strings.TrimSpace(resp.Ticket); ticket != "" {
		wsURL = appendQueryParam(wsURL, "ticket", ticket)
	}
	return wsURL, nil, nil
}

type dingTalkStreamFrame struct {
	SpecVersion string `json:"specVersion"`
	Type        string `json:"type"`
	Headers     struct {
		Topic     string `json:"topic"`
		MessageID string `json:"messageId"`
	} `json:"headers"`
	Data json.RawMessage `json:"data"`
}

func (m *Manager) handleDingTalkFrame(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	conn *WSConn,
	payload []byte,
) error {
	var frame dingTalkStreamFrame
	if err := json.Unmarshal(payload, &frame); err != nil {
		return err
	}
	if strings.EqualFold(frame.Type, "SYSTEM") {
		return handleDingTalkSystemFrame(ctx, conn, frame)
	}
	dataBytes := unwrapJSONPayload(frame.Data)
	if ev, ok := parseDingTalkCardAction(cfg, frame.Headers.MessageID, dataBytes); ok {
		actionErr := m.dispatchCardAction(ctx, ev)
		ackErr := writeDingTalkStreamAck(ctx, conn, frame.Headers.MessageID, actionErr)
		m.sendCardActionFeedback(ctx, cfg, creds, ev, actionErr)
		return ackErr
	}
	if err := writeDingTalkStreamAck(ctx, conn, frame.Headers.MessageID, nil); err != nil {
		return err
	}
	msg, chatID, ok := parseDingTalkInbound(cfg, dataBytes)
	if !ok {
		return nil
	}
	reply, err := m.dispatchInbound(ctx, msg)
	if err != nil {
		return err
	}
	if strings.TrimSpace(reply) != "" && chatID != "" {
		return m.sendDingTalkText(ctx, cfg, creds, chatID, reply)
	}
	return nil
}

func handleDingTalkSystemFrame(ctx context.Context, conn *WSConn, frame dingTalkStreamFrame) error {
	if strings.EqualFold(frame.Headers.Topic, "disconnect") {
		return errIMReconnectRequested
	}
	if strings.EqualFold(frame.Headers.Topic, "ping") {
		return writeDingTalkPingAck(ctx, conn, frame.Headers.MessageID, string(unwrapJSONPayload(frame.Data)))
	}
	return nil
}

func parseDingTalkCardAction(cfg ChannelConfig, msgID string, data []byte) (CardActionEvent, bool) {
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
		return CardActionEvent{}, false
	}
	targetID, decision := parseDingTalkActionURL(d.ActionURL)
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
		return CardActionEvent{}, false
	}
	return CardActionEvent{
		ChannelID:  cfg.ID,
		Provider:   ProviderDingTalk,
		ChatID:     firstNonEmpty(d.OpenConvID, d.ConversationID, cfg.DefaultChatID),
		ProjectID:  cfg.DefaultProjectID,
		TargetID:   targetID,
		Decision:   decision,
		Actor:      firstNonEmpty(d.SenderNick, d.UserID, "dingtalk-user"),
		Comment:    comment,
		EnvelopeID: msgID,
		MessageID:  msgID,
	}, true
}

func parseDingTalkActionURL(raw string) (string, string) {
	trimmed := strings.TrimSpace(raw)
	if rest, ok := strings.CutPrefix(trimmed, "solir://approve/"); ok {
		return strings.TrimSpace(rest), "approved"
	}
	if rest, ok := strings.CutPrefix(trimmed, "solir://reject/"); ok {
		return strings.TrimSpace(rest), "rejected"
	}
	return "", ""
}

func parseDingTalkInbound(cfg ChannelConfig, data []byte) (InboundMessage, string, bool) {
	var d struct {
		ConversationID string          `json:"conversationId"`
		SenderNick     string          `json:"senderNick"`
		SenderStaffID  string          `json:"senderStaffId"`
		Text           json.RawMessage `json:"text"`
		Message        string          `json:"message"`
	}
	if err := json.Unmarshal(data, &d); err != nil {
		return InboundMessage{}, "", false
	}
	content := stripMention(parseDingTalkText(d.Text, d.Message))
	if content == "" {
		return InboundMessage{}, "", false
	}
	chatID := firstNonEmpty(d.ConversationID, cfg.DefaultChatID)
	return InboundMessage{
		Channel: ProviderDingTalk,
		Sender:  firstNonEmpty(d.SenderNick, d.SenderStaffID, "dingtalk-user"),
		Room:    chatID,
		Text:    content,
	}, chatID, true
}

func writeDingTalkPingAck(ctx context.Context, conn *WSConn, msgID, echoData string) error {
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
	return conn.WriteText(ctx, raw)
}

func writeDingTalkStreamAck(ctx context.Context, conn *WSConn, msgID string, actionErr error) error {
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
	return conn.WriteText(ctx, raw)
}

func (m *Manager) fetchDingTalkAccessToken(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
) (string, error) {
	if creds.BotToken != "" {
		return creds.BotToken, nil
	}
	endpoint := providerEndpointURL(cfg, defaultDingTalkBase, "/v1.0/oauth2/accessToken")
	raw, err := m.postJSON(ctx, endpoint, nil, map[string]string{
		"appKey":    cfg.AppID,
		"appSecret": creds.Primary,
	})
	if err != nil {
		return "", err
	}
	var resp struct {
		AccessToken string `json:"accessToken"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return "", err
	}
	if strings.TrimSpace(resp.AccessToken) == "" {
		return "", errors.New("dingtalk accessToken missing")
	}
	return strings.TrimSpace(resp.AccessToken), nil
}

func (m *Manager) sendDingTalkCard(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	chatID string,
	card LocalizedApprovalCard,
) error {
	token, err := m.fetchDingTalkAccessToken(ctx, cfg, creds)
	if err != nil {
		return err
	}
	actionCard := card.NativePayload["actionCard"]
	if actionCard == nil {
		actionCard = card.NativePayload
	}
	paramBytes, err := json.Marshal(actionCard)
	if err != nil {
		return err
	}
	endpoint := providerEndpointURL(cfg, defaultDingTalkBase, "/v1.0/robot/groupMessages/send")
	headers := http.Header{"x-acs-dingtalk-access-token": []string{token}}
	_, err = m.postJSON(ctx, endpoint, headers, map[string]any{
		"openConversationId": chatID,
		"robotCode":          cfg.AppID,
		"msgKey":             "sampleActionCard6",
		"msgParam":           string(paramBytes),
		"msgtype":            "actionCard",
		"actionCard":         actionCard,
	})
	return err
}

func (m *Manager) sendDingTalkText(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	chatID string,
	text string,
) error {
	token, err := m.fetchDingTalkAccessToken(ctx, cfg, creds)
	if err != nil {
		return err
	}
	paramBytes, err := json.Marshal(map[string]string{"content": text})
	if err != nil {
		return err
	}
	endpoint := providerEndpointURL(cfg, defaultDingTalkBase, "/v1.0/robot/groupMessages/send")
	headers := http.Header{"x-acs-dingtalk-access-token": []string{token}}
	_, err = m.postJSON(ctx, endpoint, headers, map[string]any{
		"openConversationId": chatID,
		"robotCode":          cfg.AppID,
		"msgKey":             "sampleText",
		"msgParam":           string(paramBytes),
	})
	return err
}

func (m *Manager) sendCardActionFeedback(
	ctx context.Context,
	cfg ChannelConfig,
	creds resolvedChannelCreds,
	ev CardActionEvent,
	actionErr error,
) {
	if strings.TrimSpace(ev.ChatID) == "" {
		return
	}
	locale := ResolveCardLocale(cfg.Locale, m.resolveHostLocale())
	notice := FormatDecisionNotice(locale, ev.Decision, ev.Actor, cfg.Provider, ev.Comment)
	if actionErr != nil {
		notice = actionErr.Error()
	}
	if err := m.pushTextReply(ctx, cfg, creds, ev.ChatID, notice); err != nil {
		slog.Debug("im card feedback reply failed", "channelId", cfg.ID, "err", err)
	}
}

func (m *Manager) postJSON(ctx context.Context, targetURL string, headers http.Header, body any) ([]byte, error) {
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	reqHeaders := http.Header{"Content-Type": []string{"application/json; charset=utf-8"}}
	for k, vals := range headers {
		reqHeaders[k] = append([]string(nil), vals...)
	}
	return m.postRaw(ctx, targetURL, reqHeaders, encoded)
}

func (m *Manager) postRaw(ctx context.Context, targetURL string, headers http.Header, body []byte) ([]byte, error) {
	if !m.cfg.WSDialConfig.AllowTestLoopback {
		if err := sandbox.ValidatePublicURL(targetURL); err != nil {
			return nil, err
		}
	}
	var reader io.Reader
	if len(body) > 0 {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, targetURL, reader)
	if err != nil {
		return nil, err
	}
	for k, vals := range headers {
		for _, val := range vals {
			req.Header.Add(k, val)
		}
	}
	resp, err := m.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxIMHTTPResponseBytes))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("im http %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return raw, nil
}

func providerEndpointURL(cfg ChannelConfig, defaultBase, path string) string {
	base := strings.TrimRight(strings.TrimSpace(cfg.EndpointOverride), "/")
	if base == "" {
		return defaultBase + path
	}
	if strings.HasSuffix(base, path) {
		return base
	}
	return base + path
}

func appendQueryParam(rawURL, key, value string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return rawURL
	}
	q := u.Query()
	q.Set(key, value)
	u.RawQuery = q.Encode()
	return u.String()
}

func unwrapJSONPayload(raw json.RawMessage) []byte {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil
	}
	if trimmed[0] == '"' {
		var unquoted string
		if err := json.Unmarshal(trimmed, &unquoted); err == nil {
			return []byte(unquoted)
		}
	}
	return trimmed
}
