package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/connector"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

type remoteProjectWire struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	WorkspaceID      string `json:"workspaceId"`
	Instructions     string `json:"instructions"`
	Archived         bool   `json:"archived"`
	MainConversation string `json:"mainConversationId"`
	LocalDirectories []struct {
		ID string `json:"id"`
	} `json:"localDirectories"`
}

type remoteConversationWire struct {
	ID                   string `json:"id"`
	WorkspaceID          string `json:"workspaceId"`
	Title                string `json:"title"`
	ProjectID            string `json:"projectId"`
	ProjectRole          string `json:"projectRole"`
	ParentConversationID string `json:"parentConversationId"`
	LastTurnStatus       string `json:"lastTurnStatus"`
	RunningTurnCount     int    `json:"runningTurnCount"`
	UpdatedAt            string `json:"updatedAt"`
}

type remoteConversationDetailWire struct {
	Conversation remoteConversationWire `json:"conversation"`
	Messages     []struct {
		ID        string `json:"id"`
		Role      string `json:"role"`
		Content   string `json:"content"`
		CreatedAt string `json:"createdAt"`
	} `json:"messages"`
	Proposals []struct {
		ID      string `json:"id"`
		Summary string `json:"summary"`
		Status  string `json:"status"`
	} `json:"proposals"`
}

func (g *Gateway) resolveClusterID(explicit string) string {
	if trimmed := strings.TrimSpace(explicit); trimmed != "" {
		return trimmed
	}
	if g.connector == nil {
		return ""
	}
	return g.connector.Snapshot().ActiveClusterID
}

func (g *Gateway) clusterWorkspaceID(clusterID string) string {
	if g.connector == nil {
		return ""
	}
	for _, p := range g.connector.Snapshot().Profiles {
		if p.ClusterID == clusterID {
			return p.WorkspaceID
		}
	}
	return ""
}

func (g *Gateway) lookupClusterDirectoriesByID(clusterID string, ids []string) []any {
	if g.connector == nil || len(ids) == 0 {
		return nil
	}
	wanted := make(map[string]bool, len(ids))
	for _, id := range ids {
		wanted[id] = true
	}
	for _, p := range g.connector.Snapshot().Profiles {
		if p.ClusterID != clusterID {
			continue
		}
		var out []any
		for _, d := range p.Directories {
			if wanted[d.ID] {
				out = append(out, map[string]string{
					"id":    d.ID,
					"path":  d.Path,
					"label": d.Label,
				})
			}
		}
		return out
	}
	return nil
}

func (g *Gateway) restoreRemoteConvAliases(aliases map[string]string) {
	g.remoteMu.Lock()
	defer g.remoteMu.Unlock()
	for sid, convID := range aliases {
		if sid != "" && convID != "" {
			g.remoteConvBySession[sid] = convID
			g.sessionByRemoteConv[convID] = sid
		}
	}
}

func (g *Gateway) snapshotRemoteConvAliases() map[string]string {
	g.remoteMu.Lock()
	defer g.remoteMu.Unlock()
	if len(g.remoteConvBySession) == 0 {
		return nil
	}
	out := make(map[string]string, len(g.remoteConvBySession))
	maps.Copy(out, g.remoteConvBySession)
	return out
}

func (g *Gateway) bindRemoteConvAlias(localSID, remoteConvID string) {
	if localSID == "" || remoteConvID == "" {
		return
	}
	g.remoteMu.Lock()
	g.remoteConvBySession[localSID] = remoteConvID
	g.sessionByRemoteConv[remoteConvID] = localSID
	g.remoteMu.Unlock()
}

func (g *Gateway) resolveRemoteConversationID(localSID string) string {
	g.remoteMu.Lock()
	defer g.remoteMu.Unlock()
	if mapped, ok := g.remoteConvBySession[localSID]; ok && mapped != "" {
		return mapped
	}
	if strings.HasPrefix(localSID, "rchat-draft-") {
		return ""
	}
	return localSID
}

func (g *Gateway) resolveLocalSessionIDForRemote(remoteConvID string) string {
	g.remoteMu.Lock()
	defer g.remoteMu.Unlock()
	if sid, ok := g.sessionByRemoteConv[remoteConvID]; ok && sid != "" {
		return sid
	}
	return remoteConvID
}

func (g *Gateway) refreshRemoteCatalogOnOnline(clusterID string) {
	g.remoteMu.Lock()
	clear(g.remoteSubs)
	g.remoteMu.Unlock()
	ctx, cancel := context.WithTimeout(g.baseCtx, 15*time.Second)
	defer cancel()
	if _, err := g.refreshRemoteCatalog(ctx, clusterID, 1, 40); err != nil {
		slog.Debug("connector auto-refresh skipped", "clusterId", clusterID, "err", err)
	}
}

func (g *Gateway) refreshRemoteCatalog(ctx context.Context, explicitClusterID string, page, size int) (*clefpb.ConnectorRefreshRemoteResponse, error) {
	if g.connector == nil {
		return nil, errors.New("connector unavailable")
	}
	clusterID := g.resolveClusterID(explicitClusterID)
	if clusterID == "" {
		return &clefpb.ConnectorRefreshRemoteResponse{Connector: g.connectorSnapshotPB()}, nil
	}
	wsID := g.clusterWorkspaceID(clusterID)
	projRaw, projErr := g.connector.CallRemoteRPC(ctx, clusterID, "remote.projects.list", map[string]any{"workspaceId": wsID})
	if projErr != nil {
		return nil, projErr
	}
	chatRaw, chatErr := g.connector.CallRemoteRPC(ctx, clusterID, "remote.chat.list", map[string]any{
		"workspaceId": wsID,
		"page":        page,
		"size":        size,
	})
	if chatErr != nil {
		return nil, chatErr
	}
	return g.applyRemoteCatalog(clusterID, wsID, projRaw, chatRaw, page, size)
}

func catalogWorkspace(ids ...string) (string, error) {
	var workspace string
	for _, id := range ids {
		if id == "" {
			continue
		}
		if workspace != "" && workspace != id {
			return "", errors.New("remote workspace changed during refresh")
		}
		workspace = id
	}
	return workspace, nil
}

func (g *Gateway) applyRemoteCatalog(clusterID, wsID string, projRaw, chatRaw json.RawMessage, page, size int) (*clefpb.ConnectorRefreshRemoteResponse, error) {
	var projects struct {
		WorkspaceID string              `json:"workspaceId"`
		Items       []remoteProjectWire `json:"items"`
	}
	var chats struct {
		WorkspaceID string                   `json:"workspaceId"`
		HasMore     bool                     `json:"hasMore"`
		Items       []remoteConversationWire `json:"items"`
	}
	if err := json.Unmarshal(projRaw, &projects); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(chatRaw, &chats); err != nil {
		return nil, err
	}
	if projects.Items == nil || chats.Items == nil {
		return nil, errors.New("incomplete remote catalog")
	}
	workspace, err := catalogWorkspace(wsID, projects.WorkspaceID, chats.WorkspaceID)
	if err != nil {
		return nil, err
	}
	projected := make([]*clefpb.Project, 0, len(projects.Items))
	for _, rp := range projects.Items {
		projected = append(projected, g.remoteProjectFromWire(clusterID, workspace, rp))
	}
	sessions := make([]*clefpb.Session, 0, len(chats.Items))
	for _, item := range chats.Items {
		sessions = append(sessions, g.remoteSessionFromWire(clusterID, workspace, item))
	}
	if err := g.storeRemoteCatalog(workspace, projected, sessions); err != nil {
		return nil, err
	}
	for _, pbProj := range projected {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_WORKSPACE, clefpb.SyncDeltaOp_SYNC_DELTA_OP_PROJECT_UPDATED, "", pbProj)
	}
	for _, sess := range sessions {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sess.GetId(), sess)
	}
	g.savePersistedState()
	return &clefpb.ConnectorRefreshRemoteResponse{
		Connector:          g.connectorSnapshotPB(),
		WorkspaceId:        workspace,
		Page:               clampInt32(page),
		Size:               clampInt32(size),
		HasMore:            chats.HasMore,
		RemoteProjectCount: clampInt32(len(projects.Items)),
		RemoteSessionCount: clampInt32(len(chats.Items)),
	}, nil
}

func (g *Gateway) storeRemoteCatalog(workspace string, projects []*clefpb.Project, sessions []*clefpb.Session) error {
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	if err := checkRemoteIDs(workspace, projects, g.projectsMeta); err != nil {
		return err
	}
	if err := checkRemoteIDs(workspace, sessions, g.sessionsMeta); err != nil {
		return err
	}
	for _, project := range projects {
		g.projectsMeta[project.GetId()] = project
	}
	for _, session := range sessions {
		existing := g.sessionsMeta[session.GetId()]
		session.EventCount = max(existing.GetEventCount(), session.GetEventCount())
		session.PermissionMode = g.permissionMode
		g.sessionsMeta[session.GetId()] = session
	}
	return nil
}

func checkRemoteIDs[T interface {
	GetId() string
	GetExecutionEnv() clefpb.ExecutionEnvironment
	GetClusterId() string
	GetRemoteWorkspaceId() string
}](workspace string, incoming []T, existing map[string]T) error {
	seen := make(map[string]bool, len(incoming))
	for _, item := range incoming {
		id := item.GetId()
		if id == "" || id != strings.TrimSpace(id) || seen[id] {
			return errors.New("invalid or duplicate remote ID")
		}
		seen[id] = true
		if workspace != "" && item.GetRemoteWorkspaceId() != workspace {
			return errors.New("remote item belongs to another workspace")
		}
		prior, ok := existing[id]
		if !ok {
			continue
		}
		if prior.GetExecutionEnv() != clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE || prior.GetClusterId() != item.GetClusterId() {
			return errors.New("remote ID conflicts with another project or session")
		}
		if prior.GetRemoteWorkspaceId() != "" && prior.GetRemoteWorkspaceId() != item.GetRemoteWorkspaceId() {
			return errors.New("remote ID belongs to another workspace")
		}
	}
	return nil
}

func (g *Gateway) remoteProjectFromWire(clusterID, wsID string, rp remoteProjectWire) *clefpb.Project {
	dirIDs := make([]string, 0, len(rp.LocalDirectories))
	for _, d := range rp.LocalDirectories {
		if d.ID != "" {
			dirIDs = append(dirIDs, d.ID)
		}
	}
	mainSID := ""
	if rp.MainConversation != "" {
		mainSID = g.resolveLocalSessionIDForRemote(rp.MainConversation)
	}
	return &clefpb.Project{
		Id:                rp.ID,
		Name:              fallbackStr(rp.Name, "Cloud Project"),
		Dir:               "remote://" + fallbackStr(rp.WorkspaceID, wsID),
		Branch:            "cloud",
		CoordinatorTool:   "remote",
		Archived:          rp.Archived,
		MainSessionId:     mainSID,
		ExecutionEnv:      clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE,
		ClusterId:         clusterID,
		RemoteWorkspaceId: fallbackStr(rp.WorkspaceID, wsID),
		BoundDirectoryIds: dirIDs,
	}
}

func (g *Gateway) remoteSessionFromWire(clusterID, wsID string, item remoteConversationWire) *clefpb.Session {
	sid := g.resolveLocalSessionIDForRemote(item.ID)
	parentSID := ""
	if item.ParentConversationID != "" {
		parentSID = g.resolveLocalSessionIDForRemote(item.ParentConversationID)
	}
	var prevEvents int32
	if item.LastTurnStatus != "" {
		prevEvents = 1
	}
	return &clefpb.Session{
		Id:                sid,
		Title:             fallbackStr(item.Title, "Cloud Chat"),
		ProjectId:         item.ProjectID,
		ParentSessionId:   parentSID,
		ToolId:            "remote",
		EventCount:        prevEvents,
		UpdatedAt:         fallbackStr(item.UpdatedAt, time.Now().UTC().Format(time.RFC3339)),
		ExecutionEnv:      clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE,
		ClusterId:         clusterID,
		RemoteWorkspaceId: fallbackStr(item.WorkspaceID, wsID),
		RemoteProjectRole: item.ProjectRole,
	}
}

func (g *Gateway) clearRemoteClusterState(clusterID string) {
	if clusterID == "" {
		return
	}
	g.stateMu.Lock()
	for pid, proj := range g.projectsMeta {
		if proj != nil && proj.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE && proj.GetClusterId() == clusterID {
			delete(g.projectsMeta, pid)
		}
	}
	for sid, sess := range g.sessionsMeta {
		if sess != nil && sess.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE && sess.GetClusterId() == clusterID {
			delete(g.sessionsMeta, sid)
		}
	}
	g.stateMu.Unlock()
}

func (g *Gateway) createRemoteSessionMeta(in *clefpb.CreateSessionRequest) (*clefpb.Session, error) {
	clusterID := g.resolveClusterID(in.GetClusterId())
	if clusterID == "" {
		return nil, errors.New("no active remote cluster for remote session")
	}
	id := fmt.Sprintf("rchat-draft-%d", time.Now().UTC().UnixNano())
	sess := &clefpb.Session{
		Id:                id,
		Title:             fallbackStr(in.GetTitle(), "New Cloud Chat"),
		ProjectId:         strings.TrimSpace(in.GetProjectId()),
		ParentSessionId:   strings.TrimSpace(in.GetParentSessionId()),
		ToolId:            "remote",
		Model:             strings.TrimSpace(in.GetModel()),
		Effort:            strings.TrimSpace(in.GetEffort()),
		PermissionMode:    g.currentPermissionMode(),
		ExecutionEnv:      clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE,
		ClusterId:         clusterID,
		RemoteWorkspaceId: g.clusterWorkspaceID(clusterID),
		UpdatedAt:         time.Now().UTC().Format(time.RFC3339),
	}
	g.stateMu.Lock()
	g.sessionsMeta[id] = sess
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, id, sess)
	return sess, nil
}

func (g *Gateway) isRemoteCreateRequest(in *clefpb.CreateSessionRequest, projectID string) bool {
	if in.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
		return true
	}
	if projectID == "" {
		return false
	}
	_, isRem := g.isRemoteProject(projectID)
	return isRem
}

func (g *Gateway) isRemoteSession(sid string) (*clefpb.Session, bool) {
	sess := g.sessionSnapshot(sid)
	if sess == nil {
		return nil, false
	}
	return sess, sess.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE
}

func (g *Gateway) isRemoteProject(pid string) (*clefpb.Project, bool) {
	g.stateMu.RLock()
	proj := g.projectsMeta[pid]
	g.stateMu.RUnlock()
	if proj == nil {
		return nil, false
	}
	return proj, proj.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE
}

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

	callCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	raw, err := g.connector.CallRemoteRPC(callCtx, clusterID, "remote.chat.send", map[string]any{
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
		Streaming: data.Status == "running",
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sid, blk)
}

func (g *Gateway) completeRemoteTurnFromServer(clusterID, sid string, ev connector.RemoteWorkspaceEvent) {
	g.setSessionRunStatus(sid, "idle")
	ctx, cancel := context.WithTimeout(g.baseCtx, 10*time.Second)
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
	raw, err := g.connector.CallRemoteRPC(ctx, clusterID, "remote.chat.get", map[string]any{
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

func (g *Gateway) stopRemoteSession(ctx context.Context, sess *clefpb.Session) {
	if g.connector == nil {
		return
	}
	convID := g.resolveRemoteConversationID(sess.GetId())
	if convID == "" {
		return
	}
	clusterID := g.resolveClusterID(sess.GetClusterId())
	wsID := fallbackStr(sess.GetRemoteWorkspaceId(), g.clusterWorkspaceID(clusterID))
	if _, err := g.connector.CallRemoteRPC(ctx, clusterID, "remote.chat.cancel", map[string]any{
		"workspaceId":    wsID,
		"conversationId": convID,
		"isMain":         sess.GetRemoteProjectRole() == "main",
	}); err != nil {
		slog.Debug("remote cancel skipped", "sessionId", sess.GetId(), "err", err)
	}
	g.setSessionRunStatus(sess.GetId(), "idle")
}

func (g *Gateway) unsubscribeRemoteEvents(ctx context.Context, clusterID, subID string) {
	if subID == "" || g.connector == nil {
		return
	}
	if _, err := g.connector.CallRemoteRPC(ctx, clusterID, "remote.events.unsubscribe", map[string]string{"subscriptionId": subID}); err != nil {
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
	if g.connector == nil {
		return
	}
	convID := g.resolveRemoteConversationID(sess.GetId())
	if convID == "" {
		return
	}
	clusterID := g.resolveClusterID(sess.GetClusterId())
	wsID := fallbackStr(sess.GetRemoteWorkspaceId(), g.clusterWorkspaceID(clusterID))
	if _, err := g.connector.CallRemoteRPC(ctx, clusterID, "remote.chat.delete", map[string]any{
		"workspaceId":    wsID,
		"conversationId": convID,
	}); err != nil {
		slog.Debug("remote delete skipped", "sessionId", sess.GetId(), "err", err)
	}
}

func (g *Gateway) listRemoteProjectThreads(ctx context.Context, proj *clefpb.Project) []*clefpb.SessionThread {
	if g.connector != nil {
		raw, err := g.connector.CallRemoteRPC(ctx, proj.GetClusterId(), "remote.projects.threads.list", map[string]any{
			"workspaceId": proj.GetRemoteWorkspaceId(),
			"projectId":   proj.GetId(),
		})
		if err == nil {
			if decoded, ok := decodeRemoteThreads(raw); ok {
				return decoded
			}
		}
	}
	return g.collectSessionThreads(ctx, proj.GetId())
}

func decodeRemoteThreads(raw json.RawMessage) ([]*clefpb.SessionThread, bool) {
	var parsed struct {
		Items []struct {
			ID             string `json:"id"`
			ConversationID string `json:"conversationId"`
			Title          string `json:"title"`
			Status         string `json:"status"`
			UpdatedAt      string `json:"updatedAt"`
		} `json:"items"`
	}
	if json.Unmarshal(raw, &parsed) != nil {
		return nil, false
	}
	out := make([]*clefpb.SessionThread, 0, len(parsed.Items))
	for _, th := range parsed.Items {
		out = append(out, &clefpb.SessionThread{
			Id:        fallbackStr(th.ConversationID, th.ID),
			Title:     th.Title,
			Cli:       "remote",
			Status:    fallbackStr(th.Status, "idle"),
			UpdatedAt: th.UpdatedAt,
		})
	}
	return out, true
}
