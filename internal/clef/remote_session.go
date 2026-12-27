package clef

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/connector"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) sendRemoteSessionPrompt(sess *clefpb.Session, prompt, key string) (*clefpb.SendPromptResponse, error) {
	sid := sess.GetId()
	runID := fmt.Sprintf("rrun-%d", time.Now().UTC().UnixNano())
	result, duplicate, err := g.recordUserEvent(sessionlog.AppendInput{
		SessionID: sid, Title: sess.GetTitle(), ProjectID: sess.GetProjectId(), CLI: "remote",
		Type: "chat.prompt", BlockID: "blk-u-" + runID, BlockKind: sessionlog.BlockText, IdempotencyKey: key,
		Payload: map[string]string{"role": "user", "content": g.scrubber.ScrubString(prompt), "turnId": runID},
	})
	if err != nil || duplicate {
		return result, err
	}
	g.setSessionRunStatus(sid, "running")
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_STARTED, sid, &clefpb.TurnEvent{
		SessionId: sid,
		RunId:     runID,
	})
	g.asyncWG.Go(func() {
		g.executeRemoteSend(g.baseCtx, sess, runID, prompt, key)
	})
	return result, nil
}

func (g *Gateway) executeRemoteSend(ctx context.Context, sess *clefpb.Session, runID, prompt, key string) {
	sid := sess.GetId()
	if g.connector == nil {
		g.failRemoteTurn(sid, runID, "connector manager unavailable")
		return
	}
	clusterID := g.resolveClusterID(sess.GetClusterId())
	wsID := fallbackStr(sess.GetRemoteWorkspaceId(), g.clusterWorkspaceID(clusterID))
	remoteConvID := g.resolveRemoteConversationID(sid)

	callCtx, cancel := remoteSendBudget.bind(ctx)
	raw, err := g.connector.CallRemoteRPC(callCtx, clusterID, methodRemoteChatSend, map[string]any{
		"workspaceId":    wsID,
		"conversationId": remoteConvID,
		"text":           prompt,
		"idempotencyKey": fallbackStr(key, runID),
		"projectId":      sess.GetProjectId(),
		"projectRole":    sess.GetRemoteProjectRole(),
	})
	cancel()
	if err != nil {
		g.failRemoteTurn(sid, runID, err.Error())
		return
	}

	var accepted struct {
		Conversation remoteConversationWire `json:"conversation"`
	}
	if json.Unmarshal(raw, &accepted) != nil || accepted.Conversation.ID == "" {
		g.failRemoteTurn(sid, runID, "invalid remote chat response")
		return
	}
	if remoteConvID == "" || remoteConvID != accepted.Conversation.ID {
		g.bindRemoteConvAlias(sid, accepted.Conversation.ID)
		g.updateRemoteSessionFromAcceptance(sid, accepted.Conversation)
	}
	g.ensureRemoteSubscription(ctx, clusterID, fallbackStr(accepted.Conversation.WorkspaceID, wsID), accepted.Conversation.ID)
}

func (g *Gateway) failRemoteTurn(sid, runID, errMsg string) {
	g.setSessionRunStatus(sid, "idle")
	g.publishSystemNotice(sid, "rem-err-"+runID, errMsg, true)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED, sid, &clefpb.TurnEvent{
		SessionId: sid,
		RunId:     runID,
		Error:     errMsg,
	})
}

func (g *Gateway) updateRemoteSessionFromAcceptance(sid string, conv remoteConversationWire) {
	g.stateMu.Lock()
	orig := g.sessionsMeta[sid]
	if orig == nil {
		g.stateMu.Unlock()
		return
	}
	updated := proto.CloneOf(orig)
	if conv.Title != "" {
		updated.Title = conv.Title
	}
	if conv.WorkspaceID != "" {
		updated.RemoteWorkspaceId = conv.WorkspaceID
	}
	if updated.EventCount == 0 {
		updated.EventCount = 1
	}
	updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	g.sessionsMeta[sid] = updated
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, updated)
}

func (g *Gateway) ensureRemoteSubscription(ctx context.Context, clusterID, wsID, convID string) {
	if g.connector == nil || convID == "" {
		return
	}
	g.remoteMu.Lock()
	if _, exists := g.remoteSubs[convID]; exists {
		g.remoteMu.Unlock()
		return
	}
	g.remoteSubs[convID] = ""
	afterCursor := g.remoteCursorByConv[convID]
	g.remoteMu.Unlock()
	subID, backlog, err := g.connector.SubscribeRemoteEvents(ctx, clusterID, wsID, convID, afterCursor)
	g.remoteMu.Lock()
	if err != nil {
		delete(g.remoteSubs, convID)
		g.remoteMu.Unlock()
		return
	}
	if _, exists := g.remoteSubs[convID]; !exists {
		g.remoteMu.Unlock()
		g.unsubscribeRemoteEvents(ctx, clusterID, subID)
		return
	}
	g.remoteSubs[convID] = subID
	g.remoteMu.Unlock()
	for _, ev := range backlog {
		g.handleIncomingRemoteEvent(clusterID, ev)
	}
}

func (g *Gateway) handleIncomingRemoteEvent(clusterID string, ev connector.RemoteWorkspaceEvent) {
	g.remoteMu.Lock()
	if _, subscribed := g.remoteSubs[ev.ConversationID]; !subscribed || ev.Cursor <= g.remoteCursorByConv[ev.ConversationID] {
		g.remoteMu.Unlock()
		return
	}
	g.remoteCursorByConv[ev.ConversationID] = ev.Cursor
	g.remoteMu.Unlock()

	sid := g.resolveLocalSessionIDForRemote(ev.ConversationID)
	switch ev.Type {
	case "turn.accepted", "turn.running":
		g.setSessionRunStatus(sid, "running")
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_STARTED, sid, &clefpb.TurnEvent{
			SessionId: sid,
			RunId:     ev.TurnID,
		})
	case "tool.activity":
		g.publishRemoteToolBlock(sid, ev)
	case "turn.succeeded", "turn.failed", "turn.canceled":
		g.completeRemoteTurnFromServer(clusterID, sid, ev)
	}
}

func (g *Gateway) publishRemoteToolBlock(sid string, ev connector.RemoteWorkspaceEvent) {
	var data struct {
		Name   string `json:"name"`
		Status string `json:"status"`
		Text   string `json:"text"`
	}
	if json.Unmarshal(ev.Data, &data) != nil {
		data.Name = "tool"
	}
	blkID := fmt.Sprintf("rem-tool-%d", ev.Cursor)
	blk := &clefpb.StreamBlock{
		Id:        blkID,
		SessionId: sid,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL,
		Title:     fallbackStr(data.Name, "Remote Tool"),
		Content:   g.scrubber.ScrubString(fallbackStr(data.Text, data.Status)),
		ToolId:    "remote",
		Streaming: data.Status == sessionlog.RunRunning,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sid, blk)
}

func (g *Gateway) completeRemoteTurnFromServer(clusterID, sid string, ev connector.RemoteWorkspaceEvent) {
	g.setSessionRunStatus(sid, "idle")
	ctx, cancel := remoteFinishBudget.bind(g.baseCtx)
	defer cancel()
	if blocks, err := g.fetchAndSyncRemoteConversation(ctx, clusterID, ev.WorkspaceID, ev.ConversationID, sid); err == nil && len(blocks) > 0 {
		last := blocks[len(blocks)-1]
		if last.GetRole() == clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT {
			g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sid, last)
		}
	}
	errStr := ""
	if ev.Type == "turn.failed" {
		errStr = "remote turn failed"
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED, sid, &clefpb.TurnEvent{
		SessionId: sid,
		RunId:     ev.TurnID,
		Error:     errStr,
	})
}

func (g *Gateway) loadRemoteSessionBlocks(ctx context.Context, sess *clefpb.Session, in *clefpb.LoadSessionBlocksRequest) (*clefpb.LoadSessionBlocksResponse, error) {
	sid := sess.GetId()
	remoteConvID := g.resolveRemoteConversationID(sid)
	if g.connector != nil && remoteConvID != "" {
		clusterID := g.resolveClusterID(sess.GetClusterId())
		wsID := fallbackStr(sess.GetRemoteWorkspaceId(), g.clusterWorkspaceID(clusterID))
		if blocks, err := g.fetchAndSyncRemoteConversation(ctx, clusterID, wsID, remoteConvID, sid); err == nil && len(blocks) > 0 {
			return &clefpb.LoadSessionBlocksResponse{
				SessionId: sid,
				Blocks:    blocks,
				LatestSeq: int64(len(blocks)),
			}, nil
		}
	}
	if g.cfg.Sessions == nil {
		return &clefpb.LoadSessionBlocksResponse{SessionId: sid}, nil
	}
	events, err := g.cfg.Sessions.Replay(sid, 0)
	if err != nil {
		return nil, err
	}
	limit := int(in.GetLimit())
	if limit <= 0 {
		limit = defaultLoadBlocksLimit
	}
	return paginateSessionEvents(sid, events, in.GetBeforeSeq(), limit, "remote"), nil
}

func (g *Gateway) fetchAndSyncRemoteConversation(
	ctx context.Context,
	clusterID, wsID, remoteConvID, localSID string,
) ([]*clefpb.StreamBlock, error) {
	raw, err := g.connector.CallRemoteRPC(ctx, clusterID, methodRemoteChatGet, map[string]any{
		"workspaceId":    wsID,
		"conversationId": remoteConvID,
	})
	if err != nil {
		return nil, err
	}
	var detail remoteConversationDetailWire
	if err := json.Unmarshal(raw, &detail); err != nil {
		return nil, err
	}
	blocks := make([]*clefpb.StreamBlock, 0, len(detail.Messages)+len(detail.Proposals))
	for i, msg := range detail.Messages {
		role := clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT
		if strings.EqualFold(msg.Role, "user") {
			role = clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER
		}
		blocks = append(blocks, &clefpb.StreamBlock{
			Id:        fallbackStr(msg.ID, fmt.Sprintf("rem-msg-%d", i)),
			SessionId: localSID,
			Role:      role,
			Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT,
			Content:   g.scrubber.ScrubString(msg.Content),
			ToolId:    "remote",
			CreatedAt: fallbackStr(msg.CreatedAt, time.Now().UTC().Format(time.RFC3339)),
		})
	}
	return blocks, nil
}

func (g *Gateway) remoteChatTarget(sess *clefpb.Session) (string, map[string]any) {
	if g.connector == nil {
		return "", nil
	}
	convID := g.resolveRemoteConversationID(sess.GetId())
	if convID == "" {
		return "", nil
	}
	clusterID := g.resolveClusterID(sess.GetClusterId())
	wsID := fallbackStr(sess.GetRemoteWorkspaceId(), g.clusterWorkspaceID(clusterID))
	return clusterID, map[string]any{"workspaceId": wsID, "conversationId": convID}
}

func (g *Gateway) stopRemoteSession(ctx context.Context, sess *clefpb.Session) {
	clusterID, params := g.remoteChatTarget(sess)
	if params == nil {
		return
	}
	params["isMain"] = sess.GetRemoteProjectRole() == "main"
	if _, err := g.connector.CallRemoteRPC(ctx, clusterID, methodRemoteChatCancel, params); err != nil {
		slog.Debug("remote cancel skipped", "sessionId", sess.GetId(), "err", err)
	}
	g.setSessionRunStatus(sess.GetId(), "idle")
}

func (g *Gateway) unsubscribeRemoteEvents(ctx context.Context, clusterID, subID string) {
	if subID == "" || g.connector == nil {
		return
	}
	if _, err := g.connector.CallRemoteRPC(ctx, clusterID, methodRemoteEventsUnsubscribe, map[string]string{"subscriptionId": subID}); err != nil {
		slog.Debug("remote unsubscribe failed", "err", err)
	}
}

func (g *Gateway) releaseRemoteSession(ctx context.Context, sess *clefpb.Session) {
	convID := g.resolveRemoteConversationID(sess.GetId())
	g.remoteMu.Lock()
	subID := g.remoteSubs[convID]
	delete(g.remoteSubs, convID)
	delete(g.remoteCursorByConv, convID)
	delete(g.remoteConvBySession, sess.GetId())
	delete(g.sessionByRemoteConv, convID)
	g.remoteMu.Unlock()
	g.unsubscribeRemoteEvents(ctx, g.resolveClusterID(sess.GetClusterId()), subID)
}

func (g *Gateway) deleteRemoteSession(ctx context.Context, sess *clefpb.Session) {
	clusterID, params := g.remoteChatTarget(sess)
	if params == nil {
		return
	}
	if _, err := g.connector.CallRemoteRPC(ctx, clusterID, methodRemoteChatDelete, params); err != nil {
		slog.Debug("remote delete skipped", "sessionId", sess.GetId(), "err", err)
	}
}
