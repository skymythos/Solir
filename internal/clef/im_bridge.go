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
)

const maxIMTitleRunes = 48

func (g *Gateway) handleIMInboundEvent(ctx context.Context, ev plugins.IMInboundEvent) (string, error) {
	if !g.asyncWG.Begin() {
		return "", errRuntimeDraining
	}
	defer g.asyncWG.End()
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

	sid := g.lookupExistingIMSession(ev)
	if sid == "" {
		sid = fmt.Sprintf("sess-im-%d", time.Now().UTC().UnixNano())
		g.createIMSessionMeta(sid, pluginID, g.defaultIMSessionToolID(), text)
	}
	route := &bridgeindex.IMRoute{
		PluginID: pluginID, ChatID: chatID, ThreadID: fallbackStr(strings.TrimSpace(ev.ThreadID), msgID),
		SessionID: sid, OwnerID: strings.TrimSpace(ev.SenderID),
	}
	in := &clefpb.SendPromptRequest{SessionId: sid, Prompt: text, WorkspaceMode: "read"}
	_, err = g.sendRoutedPrompt(ctx, nil, in, pluginID+":"+msgID, route)
	return sid, err
}

func (g *Gateway) bindPromptRoute(sid string, route *bridgeindex.IMRoute) error {
	if route == nil {
		g.deactivateReturnRouteOnLocalTakeover(sid)
		return nil
	}
	if err := g.bridgeIndex.PutIMRoute(*route); err != nil {
		return err
	}
	g.activateSessionReturnRoute(sid, route.PluginID)
	return nil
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

func (g *Gateway) resolveDefaultIMProjectID(pluginID string) string {
	if g.pluginsReg != nil {
		if entry := findPluginEntryByID(g.pluginsReg.List(), pluginID); entry != nil {
			if cfgID := strings.TrimSpace(entry.GetConfigValues()["default_project_id"]); cfgID != "" {
				return cfgID
			}
		}
	}
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	for id, proj := range g.projectsMeta {
		if proj != nil && !proj.GetArchived() && proj.GetExecutionEnv() != clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
			return id
		}
	}
	return ""
}

func (g *Gateway) createIMSessionMeta(sessionID, pluginID, toolID, prompt string) {
	title := strings.TrimSpace(prompt)
	if idx := strings.IndexByte(title, '\n'); idx >= 0 {
		title = strings.TrimSpace(title[:idx])
	}
	if len([]rune(title)) > maxIMTitleRunes {
		title = string([]rune(title)[:maxIMTitleRunes])
	}
	sess := &clefpb.Session{
		Id:                  sessionID,
		Title:               fallbackStr(title, "IM Session"),
		ProjectId:           g.resolveDefaultIMProjectID(pluginID),
		SandboxProfileId:    "default",
		ToolId:              fallbackStr(toolID, "claude"),
		PermissionMode:      g.permissionMode,
		Source:              pluginID,
		ReturnRoutePluginId: pluginID,
		ReturnRouteActive:   false,
		UpdatedAt:           time.Now().UTC().Format(time.RFC3339),
	}
	g.stateMu.Lock()
	g.sessionsMeta[sessionID] = sess
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sessionID, sess)
}

func (g *Gateway) activateSessionReturnRoute(sessionID, pluginID string) {
	g.stateMu.Lock()
	orig, ok := g.sessionsMeta[sessionID]
	var updated *clefpb.Session
	if ok && (!orig.GetReturnRouteActive() || orig.GetReturnRoutePluginId() != pluginID) {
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
	g.stateMu.RLock()
	active := g.sessionsMeta[sid].GetReturnRouteActive()
	g.stateMu.RUnlock()
	if !active {
		return
	}
	g.asyncWG.Go(func() {
		g.deliverAssistantReplyToIM(sid, content)
	})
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
	ctx, cancel := messageDeliveryBudget.bind(parentCtx)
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

func (g *Gateway) markSessionIMRouteBound(sessionID, pluginID string) {
	sid := strings.TrimSpace(sessionID)
	pid := strings.TrimSpace(pluginID)
	if sid == "" || pid == "" {
		return
	}
	g.activateSessionReturnRoute(sid, pid)
}
