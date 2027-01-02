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

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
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

type remoteProjectWire = projection.RemoteProjectWire
type remoteConversationWire = projection.RemoteConversationWire
type remoteConversationDetailWire = projection.RemoteConversationDetailWire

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

func (g *Gateway) applyRemoteCatalog(clusterID, wsID string, projRaw, chatRaw json.RawMessage, page, size int) (*clefpb.ConnectorRefreshRemoteResponse, error) {
	workspace, projected, sessions, hasMore, err := projection.ParseRemoteCatalog(clusterID, wsID, projRaw, chatRaw, g.resolveLocalSessionIDForRemote)
	if err != nil {
		return nil, err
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
		HasMore:            hasMore,
		RemoteProjectCount: clampInt32(len(projected)),
		RemoteSessionCount: clampInt32(len(sessions)),
	}, nil
}

func (g *Gateway) storeRemoteCatalog(workspace string, projects []*clefpb.Project, sessions []*clefpb.Session) error {
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	if err := projection.CheckRemoteIDs(workspace, projects, g.projectsMeta); err != nil {
		return err
	}
	if err := projection.CheckRemoteIDs(workspace, sessions, g.sessionsMeta); err != nil {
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

func (g *Gateway) remoteProjectFromWire(clusterID, wsID string, rp remoteProjectWire) *clefpb.Project {
	return projection.RemoteProjectFromWire(clusterID, wsID, rp, g.resolveLocalSessionIDForRemote)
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
			if decoded, ok := projection.DecodeRemoteThreads(raw); ok {
				return decoded
			}
		}
	}
	return g.collectSessionThreads(ctx, proj.GetId())
}
