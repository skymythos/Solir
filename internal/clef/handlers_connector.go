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
	g.handlers[clefpb.ClefOp_CLEF_OP_CONNECTOR_MATERIALS_SCAN] = g.opConnectorMaterialsScan
	g.handlers[clefpb.ClefOp_CLEF_OP_CONNECTOR_MATERIALS_PUSH] = g.opConnectorMaterialsPush
	g.handlers[clefpb.ClefOp_CLEF_OP_CONNECTOR_MATERIALS_EXPORT_ZIP] = g.opConnectorMaterialsExportZip
	g.handlers[clefpb.ClefOp_CLEF_OP_CONNECTOR_SET_BROWSER_MODE] = g.opConnectorSetBrowserMode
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
	pbProj := g.remoteProjectFromWire(clusterID, wsID, rp)
	if err := g.storeRemoteCatalog(wsID, []*clefpb.Project{pbProj}, nil); err != nil {
		return nil, err
	}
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
		Id:                out.Thread.ConversationID,
		Title:             fallbackStr(out.Thread.Title, strings.TrimSpace(in.GetTitle())),
		ProjectId:         strings.TrimSpace(in.GetProjectId()),
		ParentSessionId:   strings.TrimSpace(in.GetParentSessionId()),
		ToolId:            "remote",
		ExecutionEnv:      clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE,
		ClusterId:         clusterID,
		RemoteWorkspaceId: wsID,
		UpdatedAt:         time.Now().UTC().Format(time.RFC3339),
	}
	if err := g.storeRemoteCatalog(wsID, nil, []*clefpb.Session{sess}); err != nil {
		return nil, err
	}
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
			Capabilities: &clefpb.ConnectorCapabilities{
				BrowserMode:            fallbackStr(p.Capabilities.BrowserMode, connector.BrowserModeIsolated),
				DesktopVscodeAvailable: p.Capabilities.DesktopVSCodeAvailable,
			},
		})
	}
	return &clefpb.ConnectorSnapshot{
		ActiveClusterId: snap.ActiveClusterID,
		Profiles:        profiles,
	}
}

func (g *Gateway) scanConnectorMaterialsBundle(clusterID string, includeSessions bool) (*connector.MaterialScanBundle, error) {
	var dirs []connector.DispatchedDirectory
	if g.connector != nil {
		snap := g.connector.Snapshot()
		target := strings.TrimSpace(clusterID)
		if target == "" {
			target = snap.ActiveClusterID
		}
		for _, p := range snap.Profiles {
			if p.ClusterID == target {
				dirs = p.Directories
				break
			}
		}
	}
	var scrub func(string) string
	if g.scrubber != nil {
		scrub = g.scrubber.ScrubString
	}
	return connector.ScanLocalMaterials(connector.MaterialScanConfig{
		UserHome:        g.cfg.UserHome,
		AuthorizedDirs:  dirs,
		Grant:           g.currentDiscoveryGrant(),
		IncludeSessions: includeSessions,
		Scrub:           scrub,
	})
}

func (g *Gateway) opConnectorMaterialsScan(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ConnectorMaterialsScanRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	bundle, err := g.scanConnectorMaterialsBundle(in.GetClusterId(), in.GetIncludeSessions())
	if err != nil {
		return nil, err
	}
	items := make([]*clefpb.ConnectorMaterialItem, 0, len(bundle.Items))
	for _, c := range bundle.Items {
		items = append(items, &clefpb.ConnectorMaterialItem{
			Id:                c.Wire.ID,
			Kind:              c.Wire.Kind,
			Source:            c.Wire.Source,
			Scope:             c.Wire.Scope,
			Name:              c.Wire.Name,
			ProjectName:       c.Wire.ProjectName,
			ProjectPath:       c.Wire.ProjectPath,
			Preview:           c.Preview,
			ScrubbedKeys:      c.ScrubbedKeys,
			SizeBytes:         c.SizeBytes,
			SelectedByDefault: c.SelectedByDefault,
		})
	}
	return &clefpb.ConnectorMaterialsScanResponse{
		DiscoveryGranted:  bundle.DiscoveryGranted,
		Items:             items,
		Warnings:          bundle.Warnings,
		TotalScrubbedKeys: clampInt32(bundle.TotalScrubbedKeys),
	}, nil
}

func (g *Gateway) opConnectorMaterialsPush(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.connector == nil {
		return nil, errors.New("connector manager unavailable")
	}
	var in clefpb.ConnectorMaterialsPushRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	bundle, err := g.scanConnectorMaterialsBundle(in.GetClusterId(), true)
	if err != nil {
		return nil, err
	}
	if !bundle.DiscoveryGranted {
		return nil, errors.New("host discovery permission has not been granted")
	}
	manifestJSON, _, warnings, err := connector.BuildImportManifestJSON(bundle, in.GetSelectedIds())
	if err != nil {
		return nil, err
	}
	pushCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	receipt, err := g.connector.PushImportStaging(pushCtx, in.GetClusterId(), manifestJSON, warnings)
	if err != nil {
		return nil, err
	}
	return &clefpb.ConnectorMaterialsPushResponse{
		StagingId:  receipt.StagingID,
		DeviceName: receipt.DeviceName,
		ItemCount:  clampInt32(receipt.ItemCount),
		CreatedAt:  receipt.CreatedAt,
		ExpiresAt:  receipt.ExpiresAt,
		ConfirmUrl: receipt.ConfirmURL,
		Warnings:   receipt.Warnings,
	}, nil
}

func (g *Gateway) opConnectorMaterialsExportZip(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ConnectorMaterialsExportZipRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	bundle, err := g.scanConnectorMaterialsBundle(in.GetClusterId(), true)
	if err != nil {
		return nil, err
	}
	if !bundle.DiscoveryGranted {
		return nil, errors.New("host discovery permission has not been granted")
	}
	manifestJSON, count, warnings, err := connector.BuildImportManifestJSON(bundle, in.GetSelectedIds())
	if err != nil {
		return nil, err
	}
	zipBytes, err := connector.BuildStoredManifestZip(manifestJSON)
	if err != nil {
		return nil, err
	}
	savedPath, err := connector.WriteMaterialsZip(g.cfg.SolirHome, g.cfg.UserHome, in.GetDestinationPath(), zipBytes)
	if err != nil {
		return nil, err
	}
	return &clefpb.ConnectorMaterialsExportZipResponse{
		FilePath:  savedPath,
		ItemCount: clampInt32(count),
		SizeBytes: int64(len(zipBytes)),
		Warnings:  warnings,
	}, nil
}

func (g *Gateway) opConnectorSetBrowserMode(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.connector == nil {
		return nil, errors.New("connector manager unavailable")
	}
	var in clefpb.ConnectorSetBrowserModeRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if _, err := g.connector.SetBrowserMode(in.GetClusterId(), in.GetMode()); err != nil {
		return nil, err
	}
	snap := g.connectorSnapshotPB()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_CONNECTOR, clefpb.SyncDeltaOp_SYNC_DELTA_OP_CONNECTOR_UPDATED, "", snap)
	return snap, nil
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
