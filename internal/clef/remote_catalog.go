package clef

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const (
	methodRemoteProjectsCreate        = "remote.projects.create"
	methodRemoteProjectsThreadsCreate = "remote.projects.threads.create"
	methodRemoteProjectsList          = "remote.projects.list"
	methodRemoteChatList              = "remote.chat.list"
	methodRemoteProjectsThreadsList   = "remote.projects.threads.list"
	methodRemoteChatSend              = "remote.chat.send"
	methodRemoteChatGet               = "remote.chat.get"
	methodRemoteChatCancel            = "remote.chat.cancel"
	methodRemoteEventsUnsubscribe     = "remote.events.unsubscribe"
	methodRemoteChatDelete            = "remote.chat.delete"
)

func (g *Gateway) refreshRemoteCatalogOnOnline(clusterID string) {
	g.remoteMu.Lock()
	clear(g.remoteSubs)
	g.remoteMu.Unlock()
	ctx, cancel := remoteCatalogBudget.bind(g.baseCtx)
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
	projRaw, projErr := g.connector.CallRemoteRPC(ctx, clusterID, methodRemoteProjectsList, map[string]any{"workspaceId": wsID})
	if projErr != nil {
		return nil, projErr
	}
	chatRaw, chatErr := g.connector.CallRemoteRPC(ctx, clusterID, methodRemoteChatList, map[string]any{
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

func (g *Gateway) listRemoteProjectThreads(ctx context.Context, proj *clefpb.Project) []*clefpb.SessionThread {
	if g.connector != nil {
		raw, err := g.connector.CallRemoteRPC(ctx, proj.GetClusterId(), methodRemoteProjectsThreadsList, map[string]any{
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
