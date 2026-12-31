package clef

import (
	"context"
	"errors"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	ghplugin "github.com/SkyMythos-ai/skybot/internal/plugins/github"
)

func (g *Gateway) enrichedPluginEntry(entry *clefpb.PluginEntry) *clefpb.PluginEntry {
	if g.pluginMgr == nil || entry == nil {
		return entry
	}
	g.pluginMgr.EnrichEntries([]*clefpb.PluginEntry{entry})
	return entry
}

func (g *Gateway) enrichedPluginList() []*clefpb.PluginEntry {
	if g.pluginsReg == nil {
		return nil
	}
	entries := g.pluginsReg.List()
	if g.pluginMgr != nil {
		return g.pluginMgr.EnrichEntries(entries)
	}
	return entries
}

func (g *Gateway) publishPluginsSync() {
	if g.pluginsReg == nil {
		return
	}
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_EXTENSIBILITY,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_PLUGINS_UPDATED,
		"",
		&clefpb.PluginsListResponse{Plugins: g.enrichedPluginList()},
	)
}

func (g *Gateway) opPluginsList(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	if g.pluginsReg == nil {
		return &clefpb.PluginsListResponse{}, nil
	}
	return &clefpb.PluginsListResponse{Plugins: g.enrichedPluginList()}, nil
}

func (g *Gateway) decodePluginMutation(req *clefpb.RpcRequest, in proto.Message) error {
	if err := proto.Unmarshal(req.GetPayload(), in); err != nil {
		return err
	}
	if g.pluginsReg == nil {
		return errors.New("plugin registry is not initialized")
	}
	return nil
}

func (g *Gateway) finishPluginMutation(entry *clefpb.PluginEntry, err error) (proto.Message, error) {
	if err != nil {
		return nil, err
	}
	if g.pluginMgr != nil {
		g.pluginMgr.OnPluginLifecycleChanged(entry.GetId())
	}
	entry = g.enrichedPluginEntry(entry)
	g.publishPluginsSync()
	return entry, nil
}

func (g *Gateway) opPluginsInstall(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PluginInstallRequest
	if err := g.decodePluginMutation(req, &in); err != nil {
		return nil, err
	}
	return g.finishPluginMutation(g.pluginsReg.Install(&in))
}

func (g *Gateway) opPluginsUpdate(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PluginUpdateRequest
	if err := g.decodePluginMutation(req, &in); err != nil {
		return nil, err
	}
	entry, err := g.pluginsReg.Update(&in)
	if err != nil {
		g.publishPluginsSync()
		return nil, err
	}
	return g.finishPluginMutation(entry, nil)
}

func (g *Gateway) opPluginsToggle(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PluginToggleRequest
	if err := g.decodePluginMutation(req, &in); err != nil {
		return nil, err
	}
	return g.finishPluginMutation(g.pluginsReg.Toggle(in.GetPluginId(), in.GetEnabled()))
}

func (g *Gateway) opPluginsRemove(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PluginRemoveRequest
	if err := g.decodePluginMutation(req, &in); err != nil {
		return nil, err
	}
	removed, err := g.pluginsReg.Remove(in.GetPluginId())
	if err != nil {
		return nil, err
	}
	if removed {
		if g.pluginMgr != nil {
			g.pluginMgr.OnPluginLifecycleChanged(in.GetPluginId())
		}
		g.publishPluginsSync()
	}
	return &clefpb.PluginRemoveResponse{
		PluginId: strings.TrimSpace(in.GetPluginId()),
		Removed:  removed,
	}, nil
}

func (g *Gateway) opPluginsConfigure(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PluginConfigureRequest
	if err := g.decodePluginMutation(req, &in); err != nil {
		return nil, err
	}
	return g.finishPluginMutation(g.pluginsReg.Configure(in.GetPluginId(), in.GetConfigValues()))
}

func (g *Gateway) opPluginsTestConnection(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PluginTestConnectionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.pluginMgr == nil {
		return nil, errors.New("plugin runtime manager is not initialized")
	}
	return g.pluginMgr.TestConnection(ctx, in.GetPluginId())
}

func (g *Gateway) opPluginsReconnect(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PluginReconnectRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.pluginMgr == nil {
		return nil, errors.New("plugin runtime manager is not initialized")
	}
	entry, err := g.pluginMgr.Reconnect(ctx, in.GetPluginId())
	if err != nil {
		g.publishPluginsSync()
		return nil, err
	}
	g.publishPluginsSync()
	return entry, nil
}

func (g *Gateway) opPluginsAction(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PluginActionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.pluginMgr == nil {
		return nil, errors.New("plugin runtime manager is not initialized")
	}
	if strings.TrimSpace(in.PluginId) == ghplugin.PluginID && strings.TrimSpace(in.Action) == ghplugin.SyncMerged {
		if err := requireLocalIPCPeer(conn, "GitHub merge sync requires local confirmation"); err != nil {
			return nil, err
		}
	}
	return g.pluginMgr.HandleAction(ctx, &in)
}

func (g *Gateway) opSessionTakeoverLocal(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SessionTakeoverLocalRequest
	return g.updateSessionSetting(req, &in, func(sess *clefpb.Session) { sess.ReturnRouteActive = false })
}
