package clef

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/connector"
)

func (g *Gateway) registerConnectorHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_CONNECTOR_STATUS_GET] = g.opConnectorStatusGet
	g.handlers[clefpb.ClefOp_CLEF_OP_CONNECTOR_PAIR_EXCHANGE] = g.opConnectorPairExchange
	g.handlers[clefpb.ClefOp_CLEF_OP_CONNECTOR_CLUSTER_SWITCH] = g.opConnectorClusterSwitch
	g.handlers[clefpb.ClefOp_CLEF_OP_CONNECTOR_UNPAIR] = g.opConnectorUnpair
	g.handlers[clefpb.ClefOp_CLEF_OP_CONNECTOR_DIRECTORIES_SAVE] = g.opConnectorDirectoriesSave
	g.handlers[clefpb.ClefOp_CLEF_OP_CONNECTOR_REMOTE_REFRESH] = g.opConnectorRemoteRefresh
	g.handlers[clefpb.ClefOp_CLEF_OP_REMOTE_PROJECT_CREATE] = g.opRemoteProjectCreate
	g.handlers[clefpb.ClefOp_CLEF_OP_REMOTE_THREAD_CREATE] = g.opRemoteThreadCreate
}

func (g *Gateway) opConnectorStatusGet(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	return g.connectorSnapshotPB(), nil
}

func (g *Gateway) opConnectorPairExchange(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.connector == nil {
		return nil, errors.New("connector manager unavailable")
	}
	var in clefpb.ConnectorPairExchangeRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pairCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	if _, err := g.connector.PairAndConnect(pairCtx, in.GetEndpointUrl(), in.GetLabel(), in.GetPairingCode(), in.GetDeviceName()); err != nil {
		return nil, err
	}
	snap := g.connectorSnapshotPB()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_CONNECTOR, clefpb.SyncDeltaOp_SYNC_DELTA_OP_CONNECTOR_UPDATED, "", snap)
	return snap, nil
}

func (g *Gateway) opConnectorClusterSwitch(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.connector == nil {
		return nil, errors.New("connector manager unavailable")
	}
	var in clefpb.ConnectorSwitchClusterRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if _, err := g.connector.SwitchCluster(ctx, in.GetClusterId()); err != nil {
		return nil, err
	}
	snap := g.connectorSnapshotPB()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_CONNECTOR, clefpb.SyncDeltaOp_SYNC_DELTA_OP_CONNECTOR_UPDATED, "", snap)
	return snap, nil
}

func (g *Gateway) opConnectorUnpair(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.connector == nil {
		return nil, errors.New("connector manager unavailable")
	}
	var in clefpb.ConnectorUnpairRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	target := strings.TrimSpace(in.GetClusterId())
	if target == "" {
		target = g.connector.Snapshot().ActiveClusterID
	}
	unpairCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if _, err := g.connector.UnpairCluster(unpairCtx, target); err != nil {
		return nil, err
	}
	g.clearRemoteClusterState(target)
	snap := g.connectorSnapshotPB()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_CONNECTOR, clefpb.SyncDeltaOp_SYNC_DELTA_OP_CONNECTOR_UPDATED, "", snap)
	return snap, nil
}

func (g *Gateway) opConnectorDirectoriesSave(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.connector == nil {
		return nil, errors.New("connector manager unavailable")
	}
	var in clefpb.ConnectorSaveDirectoriesRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	dirs := make([]connector.DispatchedDirectory, 0, len(in.GetDirectories()))
	for _, d := range in.GetDirectories() {
		if d == nil {
			continue
		}
		dirs = append(dirs, connector.DispatchedDirectory{
			ID:     d.GetId(),
			Path:   d.GetPath(),
			Label:  d.GetLabel(),
			Branch: d.GetBranch(),
		})
	}
	saveCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if _, err := g.connector.SaveWorkspaces(saveCtx, in.GetClusterId(), in.GetExpectedRevision(), dirs); err != nil {
		return nil, err
	}
	snap := g.connectorSnapshotPB()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_CONNECTOR, clefpb.SyncDeltaOp_SYNC_DELTA_OP_CONNECTOR_UPDATED, "", snap)
	return snap, nil
}

func (g *Gateway) opConnectorRemoteRefresh(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ConnectorRefreshRemoteRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	page := max(int(in.GetPage()), 1)
	size := int(in.GetSize())
	if size < 1 {
		size = 40
	}
	res, err := g.refreshRemoteCatalog(ctx, in.GetClusterId(), page, size)
	if err != nil {
		return nil, err
	}
	return res, nil
}

func (g *Gateway) opRemoteProjectCreate(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.connector == nil {
		return nil, errors.New("connector manager unavailable")
	}
	var in clefpb.RemoteProjectCreateRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	clusterID := g.resolveClusterID(in.GetClusterId())
	if clusterID == "" {
		return nil, errors.New("no active remote cluster")
	}
	localDirs := g.lookupClusterDirectoriesByID(clusterID, in.GetLocalDirectoryIds())
	wsID := g.clusterWorkspaceID(clusterID)
	raw, err := g.connector.CallRemoteRPC(ctx, clusterID, "remote.projects.create", struct {
		WorkspaceID      string `json:"workspaceId,omitempty"`
		Name             string `json:"name"`
		Instructions     string `json:"instructions,omitempty"`
		LocalDirectories []any  `json:"localDirectories,omitempty"`
	}{
		WorkspaceID:      wsID,
		Name:             strings.TrimSpace(in.GetName()),
		Instructions:     strings.TrimSpace(in.GetInstructions()),
		LocalDirectories: localDirs,
	})
	if err != nil {
		return nil, err
	}
	var rp remoteProjectWire
	if err := json.Unmarshal(raw, &rp); err != nil {
		return nil, err
	}
	pbProj := g.upsertRemoteProject(clusterID, wsID, rp)
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_WORKSPACE, clefpb.SyncDeltaOp_SYNC_DELTA_OP_PROJECT_UPDATED, "", pbProj)
	return pbProj, nil
}

func (g *Gateway) opRemoteThreadCreate(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.connector == nil {
		return nil, errors.New("connector manager unavailable")
	}
	var in clefpb.RemoteThreadCreateRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	clusterID := g.resolveClusterID(in.GetClusterId())
	if clusterID == "" {
		return nil, errors.New("no active remote cluster")
	}
	wsID := g.clusterWorkspaceID(clusterID)
	parentConvID := g.resolveRemoteConversationID(strings.TrimSpace(in.GetParentSessionId()))
	raw, err := g.connector.CallRemoteRPC(ctx, clusterID, "remote.projects.threads.create", struct {
		WorkspaceID          string   `json:"workspaceId,omitempty"`
		ProjectID            string   `json:"projectId"`
		ParentConversationID string   `json:"parentConversationId"`
		Title                string   `json:"title"`
		Objective            string   `json:"objective"`
		Repositories         []string `json:"repositories"`
	}{
		WorkspaceID:          wsID,
		ProjectID:            strings.TrimSpace(in.GetProjectId()),
		ParentConversationID: parentConvID,
		Title:                strings.TrimSpace(in.GetTitle()),
		Objective:            strings.TrimSpace(in.GetObjective()),
		Repositories:         []string{},
	})
	if err != nil {
		return nil, err
	}
	var out struct {
		Thread struct {
			ConversationID string `json:"conversationId"`
			Title          string `json:"title"`
		} `json:"thread"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	sess := &clefpb.Session{
		Id:                fallbackStr(out.Thread.ConversationID, "rthread-"+strings.TrimSpace(in.GetProjectId())),
		Title:             fallbackStr(out.Thread.Title, strings.TrimSpace(in.GetTitle())),
		ProjectId:         strings.TrimSpace(in.GetProjectId()),
		ParentSessionId:   strings.TrimSpace(in.GetParentSessionId()),
		ToolId:            "remote",
		ExecutionEnv:      clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE,
		ClusterId:         clusterID,
		RemoteWorkspaceId: wsID,
		UpdatedAt:         time.Now().UTC().Format(time.RFC3339),
	}
	g.stateMu.Lock()
	g.sessionsMeta[sess.GetId()] = sess
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sess.GetId(), sess)
	return sess, nil
}

func (g *Gateway) connectorSnapshotPB() *clefpb.ConnectorSnapshot {
	if g.connector == nil {
		return &clefpb.ConnectorSnapshot{}
	}
	snap := g.connector.Snapshot()
	profiles := make([]*clefpb.ConnectorClusterProfile, 0, len(snap.Profiles))
	for _, p := range snap.Profiles {
		dirs := make([]*clefpb.ConnectorDirectory, 0, len(p.Directories))
		for _, d := range p.Directories {
			dirs = append(dirs, &clefpb.ConnectorDirectory{
				Id:     d.ID,
				Path:   d.Path,
				Label:  d.Label,
				Branch: d.Branch,
			})
		}
		profiles = append(profiles, &clefpb.ConnectorClusterProfile{
			ClusterId:       p.ClusterID,
			Label:           p.Label,
			EndpointUrl:     p.EndpointURL,
			Paired:          p.Paired,
			State:           mapConnectorStatePB(p.State),
			DeviceId:        p.DeviceID,
			DeviceName:      p.DeviceName,
			WorkspaceId:     p.WorkspaceID,
			UserDisplayName: p.UserDisplayName,
			UserEmail:       p.UserEmail,
			Revision:        p.Revision,
			LastSeenUnixMs:  p.LastSeenUnixMs,
			StatusReason:    p.StatusReason,
			Directories:     dirs,
		})
	}
	return &clefpb.ConnectorSnapshot{
		ActiveClusterId: snap.ActiveClusterID,
		Profiles:        profiles,
	}
}

func (g *Gateway) publishConnectorSync() {
	snap := g.connectorSnapshotPB()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_CONNECTOR, clefpb.SyncDeltaOp_SYNC_DELTA_OP_CONNECTOR_UPDATED, "", snap)
}

func mapConnectorStatePB(state string) clefpb.ConnectorConnectionState {
	switch state {
	case connector.StateUnpaired:
		return clefpb.ConnectorConnectionState_CONNECTOR_CONNECTION_STATE_UNPAIRED
	case connector.StateConnecting:
		return clefpb.ConnectorConnectionState_CONNECTOR_CONNECTION_STATE_CONNECTING
	case connector.StateOnline:
		return clefpb.ConnectorConnectionState_CONNECTOR_CONNECTION_STATE_ONLINE
	case connector.StateOffline:
		return clefpb.ConnectorConnectionState_CONNECTOR_CONNECTION_STATE_OFFLINE
	case connector.StateDisabledWorkstation:
		return clefpb.ConnectorConnectionState_CONNECTOR_CONNECTION_STATE_DISABLED_WORKSTATION
	case connector.StateAuthError:
		return clefpb.ConnectorConnectionState_CONNECTOR_CONNECTION_STATE_AUTH_ERROR
	default:
		return clefpb.ConnectorConnectionState_CONNECTOR_CONNECTION_STATE_UNSPECIFIED
	}
}
