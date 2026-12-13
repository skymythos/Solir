package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) handleIMInboundEvent(ctx context.Context, ev plugins.IMInboundEvent) (string, error) {
	if g.bridgeIndex == nil {
		return "", errors.New("bridge index is unavailable")
	}
	pluginID := strings.TrimSpace(ev.PluginID)
	chatID := strings.TrimSpace(ev.ChatID)
	msgID := strings.TrimSpace(ev.MessageID)
	text := strings.TrimSpace(ev.Text)
	if pluginID == "" || chatID == "" || msgID == "" || text == "" {
		return "", errors.New("plugin_id, chat_id, message_id, and text are required")
	}
	alreadySeen, err := g.bridgeIndex.MarkInboundSeen(pluginID, msgID)
	if err != nil {
		return "", err
	}
	if alreadySeen {
		return "", nil
	}

	sessionID, toolID, err := g.resolveOrCreateIMSession(ev)
	if err != nil {
		return "", err
	}
	runID := fmt.Sprintf("im-run-%d", time.Now().UTC().UnixNano())
	if g.cfg.Sessions != nil {
		scrubbed := text
		if g.scrubber != nil {
			scrubbed = g.scrubber.ScrubString(text)
		}
		if _, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID:      sessionID,
			CLI:            toolID,
			Type:           "chat.prompt",
			BlockID:        "blk-u-" + runID,
			BlockKind:      sessionlog.BlockText,
			IdempotencyKey: pluginID + ":" + msgID,
			Payload:        map[string]string{"role": "user", "content": scrubbed, "source": pluginID},
		}); err != nil {
			slog.Debug("append im prompt failed", "sessionId", sessionID, "pluginId", pluginID, "err", err)
		}
	}
	g.submitIMAgentTurn(ctx, sessionID, runID, toolID, text)
	return sessionID, nil
}

func (g *Gateway) submitIMAgentTurn(ctx context.Context, sessionID, runID, toolID, prompt string) {
	if g.cfg.Loop == nil {
		return
	}
	effectivePrompt := g.resetWaveBudgetAndCoalesceWakeups(sessionID, prompt)
	reqSnap := &clefpb.SendPromptRequest{
		SessionId: sessionID,
		Prompt:    prompt,
		ToolId:    toolID,
	}
	parentCtx := context.WithoutCancel(ctx)
	if g.baseCtx != nil {
		parentCtx = g.baseCtx
	}
	g.asyncWG.Add(1)
	go func() {
		defer g.asyncWG.Done()
		if err := g.cfg.Loop.Submit(parentCtx, sessionID, func(runCtx context.Context) error {
			return g.executeAgentTurn(runCtx, nil, sessionID, runID, toolID, effectivePrompt, reqSnap)
		}); err != nil {
			slog.Debug("im session loop submit ended", "sessionId", sessionID, "runId", runID, "err", err)
		}
	}()
}

func (g *Gateway) resolveOrCreateIMSession(ev plugins.IMInboundEvent) (string, string, error) {
	sid := g.lookupExistingIMSession(ev)
	if sid != "" {
		toolID := g.activateSessionReturnRoute(sid, ev.PluginID)
		threadID := fallbackStr(strings.TrimSpace(ev.ThreadID), strings.TrimSpace(ev.MessageID))
		if err := g.bridgeIndex.PutIMRoute(bridgeindex.IMRoute{
			PluginID:  ev.PluginID,
			ChatID:    ev.ChatID,
			ThreadID:  threadID,
			SessionID: sid,
			OwnerID:   strings.TrimSpace(ev.SenderID),
		}); err != nil {
			return "", "", err
		}
		return sid, toolID, nil
	}

	sid = fmt.Sprintf("sess-im-%d", time.Now().UTC().UnixNano())
	toolID := g.defaultIMSessionToolID()
	g.createIMSessionMeta(sid, ev.PluginID, toolID, ev.Text)
	threadID := fallbackStr(strings.TrimSpace(ev.ThreadID), strings.TrimSpace(ev.MessageID))
	if err := g.bridgeIndex.PutIMRoute(bridgeindex.IMRoute{
		PluginID:  ev.PluginID,
		ChatID:    ev.ChatID,
		ThreadID:  threadID,
		SessionID: sid,
		OwnerID:   strings.TrimSpace(ev.SenderID),
	}); err != nil {
		return "", "", err
	}
	return sid, toolID, nil
}

func (g *Gateway) lookupExistingIMSession(ev plugins.IMInboundEvent) string {
	if replyID := strings.TrimSpace(ev.ReplyToMessageID); replyID != "" {
		if origin, ok, err := g.bridgeIndex.GetNotificationOrigin(ev.PluginID, ev.ChatID, replyID); err == nil && ok {
			if g.sessionSnapshot(origin.SessionID) != nil {
				return origin.SessionID
			}
		}
	}
	if threadID := strings.TrimSpace(ev.ThreadID); threadID != "" {
		if route, ok, err := g.bridgeIndex.GetIMRoute(ev.PluginID, ev.ChatID, threadID); err == nil && ok {
			if g.sessionSnapshot(route.SessionID) != nil {
				return route.SessionID
			}
		}
	}
	if route, ok, err := g.bridgeIndex.GetIMRoute(ev.PluginID, ev.ChatID, ""); err == nil && ok {
		if g.sessionSnapshot(route.SessionID) != nil {
			return route.SessionID
		}
	}
	return ""
}

func (g *Gateway) defaultIMSessionToolID() string {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	for _, s := range g.sessionsMeta {
		if t := strings.TrimSpace(s.GetToolId()); t != "" {
			return t
		}
	}
	return "claude"
}

func (g *Gateway) createIMSessionMeta(sessionID, pluginID, toolID, prompt string) {
	title := strings.TrimSpace(prompt)
	if idx := strings.IndexByte(title, '\n'); idx >= 0 {
		title = strings.TrimSpace(title[:idx])
	}
	if len([]rune(title)) > 48 {
		title = string([]rune(title)[:48])
	}
	sess := &clefpb.Session{
		Id:                  sessionID,
		Title:               fallbackStr(title, "IM Session"),
		SandboxProfileId:    "default",
		ToolId:              fallbackStr(toolID, "claude"),
		PermissionMode:      g.permissionMode,
		Source:              pluginID,
		ReturnRoutePluginId: pluginID,
		ReturnRouteActive:   true,
		UpdatedAt:           time.Now().UTC().Format(time.RFC3339),
	}
	g.stateMu.Lock()
	g.sessionsMeta[sessionID] = sess
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sessionID, sess)
}

func (g *Gateway) activateSessionReturnRoute(sessionID, pluginID string) string {
	g.stateMu.Lock()
	orig, ok := g.sessionsMeta[sessionID]
	var updated *clefpb.Session
	toolID := "claude"
	if ok {
		toolID = fallbackStr(orig.GetToolId(), "claude")
		updated = proto.Clone(orig).(*clefpb.Session)
		updated.ReturnRoutePluginId = pluginID
		updated.ReturnRouteActive = true
		updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		g.sessionsMeta[sessionID] = updated
	}
	g.stateMu.Unlock()
	if updated != nil {
		g.savePersistedState()
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sessionID, updated)
	}
	return toolID
}

func (g *Gateway) deactivateReturnRouteOnLocalTakeover(sessionID string) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return
	}
	g.stateMu.Lock()
	orig, ok := g.sessionsMeta[sid]
	var updated *clefpb.Session
	if ok && orig.GetReturnRouteActive() {
		updated = proto.Clone(orig).(*clefpb.Session)
		updated.ReturnRouteActive = false
		updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		g.sessionsMeta[sid] = updated
	}
	g.stateMu.Unlock()
	if updated != nil {
		g.savePersistedState()
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, updated)
	}
}

func (g *Gateway) maybeDeliverIMSessionBlock(topic clefpb.SyncTopic, op clefpb.SyncDeltaOp, sessionID string, msg proto.Message) {
	if g.pluginMgr == nil || g.bridgeIndex == nil {
		return
	}
	if topic != clefpb.SyncTopic_SYNC_TOPIC_SESSIONS || op != clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED {
		return
	}
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return
	}
	blk, ok := msg.(*clefpb.StreamBlock)
	if !ok || blk == nil || blk.GetStreaming() || blk.GetRole() != clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT {
		return
	}
	content := strings.TrimSpace(blk.GetContent())
	if content == "" {
		return
	}
	g.asyncWG.Add(1)
	go func() {
		defer g.asyncWG.Done()
		g.deliverAssistantReplyToIM(sid, content)
	}()
}

func (g *Gateway) deliverAssistantReplyToIM(sessionID, content string) {
	sess := g.sessionSnapshot(sessionID)
	if sess == nil || !sess.GetReturnRouteActive() {
		return
	}
	pluginID := strings.TrimSpace(sess.GetReturnRoutePluginId())
	if pluginID == "" {
		return
	}
	route, ok, err := g.bridgeIndex.GetIMRouteBySession(sessionID)
	if err != nil || !ok || route.PluginID != pluginID {
		return
	}
	scrubbed := content
	if g.scrubber != nil {
		scrubbed = g.scrubber.ScrubString(content)
	}
	parentCtx := context.Background()
	if g.baseCtx != nil {
		parentCtx = g.baseCtx
	}
	ctx, cancel := context.WithTimeout(parentCtx, 20*time.Second)
	defer cancel()
	sentMsgID, err := g.pluginMgr.DeliverIMReply(ctx, pluginID, plugins.IMDeliveryTarget{
		ChatID:           route.ChatID,
		ThreadID:         route.ThreadID,
		ReplyToMessageID: route.ThreadID,
		SessionID:        sessionID,
	}, scrubbed)
	if err != nil {
		slog.Debug("deliver im reply failed", "sessionId", sessionID, "pluginId", pluginID, "err", err)
		return
	}
	if strings.TrimSpace(sentMsgID) != "" {
		if err := g.bridgeIndex.PutNotificationOrigin(bridgeindex.NotificationOrigin{
			PluginID:  pluginID,
			ChatID:    route.ChatID,
			MessageID: sentMsgID,
			SessionID: sessionID,
			OwnerID:   route.OwnerID,
		}); err != nil {
			slog.Debug("store im notification origin failed", "sessionId", sessionID, "err", err)
		}
	}
}
