package clef

import (
	"errors"
	"fmt"
	"maps"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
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
