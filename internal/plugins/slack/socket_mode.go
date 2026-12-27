package slack

import (
	"context"
	"encoding/json"
	"log/slog"
	"regexp"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/coder/websocket"
)

var slackMentionRE = regexp.MustCompile(`<@[A-Z0-9_]+>\s*`)

func (r *Runtime) runSocketModeSession(ctx context.Context) bool {
	botTok, appTok, ok := r.session.Credentials()
	if !ok {
		r.session.SetStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED, "", "")
		return false
	}
	authInfo, err := r.cfg.Client.AuthTest(ctx, botTok)
	if err != nil {
		r.session.SetStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_ERROR, "", err.Error())
		return false
	}
	r.setSelfIDs(authInfo.UserID, authInfo.BotID)
	label := formatSlackAccountLabel(authInfo)

	wsURL, err := r.cfg.Client.OpenSocketModeURL(ctx, appTok)
	if err != nil {
		r.session.SetStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_ERROR, label, err.Error())
		return false
	}
	return r.session.RunTextSocket(ctx, r.cfg.Client.HTTPClient.Transport, wsURL, label, r.handleSocketEnvelope)
}

type socketEnvelope struct {
	EnvelopeID string          `json:"envelope_id"`
	Type       string          `json:"type"`
	Payload    json.RawMessage `json:"payload"`
}

func (r *Runtime) handleSocketEnvelope(ctx context.Context, conn *websocket.Conn, raw []byte) bool {
	var env socketEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return false
	}
	if envID := strings.TrimSpace(env.EnvelopeID); envID != "" {
		ackBytes, err := json.Marshal(map[string]string{"envelope_id": envID})
		if err == nil {
			if wErr := conn.Write(ctx, websocket.MessageText, ackBytes); wErr != nil {
				slog.Debug("slack socket ack failed", "envelopeId", envID, "err", wErr)
			}
		}
	}
	switch env.Type {
	case "disconnect":
		return true
	case "events_api":
		r.handleEventsAPI(ctx, env.Payload)
	case "interactive":
		r.handleInteractivePayload(ctx, env.Payload)
	}
	return false
}

type slackEventItem struct {
	Type        string `json:"type"`
	Channel     string `json:"channel"`
	ChannelType string `json:"channel_type"`
	User        string `json:"user"`
	BotID       string `json:"bot_id"`
	Subtype     string `json:"subtype"`
	Text        string `json:"text"`
	TS          string `json:"ts"`
	ThreadTS    string `json:"thread_ts"`
}

type eventsAPIPayload struct {
	Event slackEventItem `json:"event"`
}

func (r *Runtime) isBotOrSelfEvent(ev slackEventItem) bool {
	if ev.BotID != "" || ev.Subtype == "bot_message" {
		return true
	}
	selfUID, selfBotID := r.selfIDs()
	if selfUID != "" && ev.User == selfUID {
		return true
	}
	return selfBotID != "" && ev.BotID == selfBotID
}

func (r *Runtime) handleEventsAPI(ctx context.Context, raw json.RawMessage) {
	var body eventsAPIPayload
	if err := json.Unmarshal(raw, &body); err != nil {
		return
	}
	ev := body.Event
	if ev.Type != "message" && ev.Type != "app_mention" {
		return
	}
	if r.isBotOrSelfEvent(ev) {
		return
	}
	channel := strings.TrimSpace(ev.Channel)
	msgTS := strings.TrimSpace(ev.TS)
	if channel == "" || msgTS == "" || !r.isInboundAllowed(channel, ev.ChannelType) {
		return
	}
	cleanedText := strings.TrimSpace(slackMentionRE.ReplaceAllString(ev.Text, ""))
	if cleanedText == "" || r.cfg.OnInboundEvent == nil {
		return
	}
	if err := r.cfg.OnInboundEvent(ctx, plugins.IMInboundEvent{
		PluginID:         PluginID,
		ChatID:           channel,
		ThreadID:         fallbackStr(ev.ThreadTS, msgTS),
		MessageID:        msgTS,
		ReplyToMessageID: strings.TrimSpace(ev.ThreadTS),
		SenderID:         strings.TrimSpace(ev.User),
		Text:             cleanedText,
	}); err != nil {
		slog.Debug("slack inbound dispatch failed", "err", err)
	}
}

func (r *Runtime) handleInteractivePayload(ctx context.Context, raw json.RawMessage) {
	var body struct {
		User struct {
			ID string `json:"id"`
		} `json:"user"`
		Channel struct {
			ID string `json:"id"`
		} `json:"channel"`
		Actions []struct {
			Value string `json:"value"`
		} `json:"actions"`
	}
	if err := json.Unmarshal(raw, &body); err != nil || len(body.Actions) == 0 {
		return
	}
	var actionVal struct {
		Nonce    string `json:"nonce"`
		Action   string `json:"action"`
		TargetID string `json:"targetId"`
		Decision string `json:"decision"`
	}
	if err := json.Unmarshal([]byte(body.Actions[0].Value), &actionVal); err != nil {
		return
	}
	if targetID := strings.TrimSpace(actionVal.TargetID); targetID != "" && strings.TrimSpace(actionVal.Decision) != "" && r.cfg.OnIMCardAction != nil {
		if err := r.cfg.OnIMCardAction(ctx, plugins.IMCardActionEvent{
			PluginID: PluginID,
			ChatID:   fallbackStr(body.Channel.ID, r.session.DefaultChatID()),
			TargetID: targetID,
			Decision: strings.ToLower(strings.TrimSpace(actionVal.Decision)),
			Actor:    strings.TrimSpace(body.User.ID),
		}); err != nil {
			slog.Debug("slack im card action failed", "err", err)
		}
		return
	}
	nonce := strings.TrimSpace(actionVal.Nonce)
	if nonce == "" || r.cfg.BridgeIndex == nil {
		return
	}
	consumed, err := r.cfg.BridgeIndex.ConsumeCardNonce(nonce, strings.TrimSpace(body.User.ID))
	if err != nil {
		slog.Debug("slack interactive nonce rejected", "err", err)
		return
	}
	if r.cfg.OnCardAction != nil {
		r.cfg.OnCardAction(consumed, actionVal.Action)
	}
}

func (r *Runtime) isInboundAllowed(channel, channelType string) bool {
	dmPolicy, allowRaw := r.session.InboundPolicy("allow_channel_ids")

	if (strings.EqualFold(channelType, "im") || strings.HasPrefix(channel, "D")) && strings.EqualFold(dmPolicy, "closed") {
		return false
	}
	if allowRaw == "" {
		return true
	}
	for part := range strings.SplitSeq(allowRaw, ",") {
		if strings.TrimSpace(part) == channel {
			return true
		}
	}
	return false
}
