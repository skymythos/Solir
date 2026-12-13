package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/automations"
	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func (g *Gateway) initStageCSubsystems() error {
	sandboxRoot := g.resolveSandboxRootPath()
	layout, err := sandbox.NewLayout(sandboxRoot)
	if err != nil {
		return err
	}

	g.hooksEngine = hooks.NewEngine(hooks.EngineConfig{
		SolirHome: g.cfg.SolirHome,
		Ledger:    g.trustLedger,
		Driver:    g.cfg.Driver,
		Layout:    layout,
		UserHome:  g.cfg.UserHome,
	})

	sched, err := automations.NewScheduler(automations.SchedulerConfig{
		SolirHome: g.cfg.SolirHome,
		Driver:    g.cfg.Driver,
		Layout:    layout,
		UserHome:  g.cfg.UserHome,
	})
	if err != nil {
		return err
	}
	g.autoScheduler = sched

	bridgeIdx, err := bridgeindex.Open(g.cfg.SolirHome, bridgeindex.WithLazyOpen())
	if err != nil {
		return err
	}

	reg, err := plugins.OpenRegistry(plugins.RegistryConfig{
		SolirHome:     g.cfg.SolirHome,
		TrustLedger:   g.trustLedger,
		SandboxDriver: g.cfg.Driver,
		SandboxLayout: layout,
		UserHome:      g.cfg.UserHome,
	})
	if err != nil {
		if cErr := bridgeIdx.Close(); cErr != nil {
			return fmt.Errorf("%w (close bridge index: %w)", err, cErr)
		}
		return err
	}
	g.bridgeIndex = bridgeIdx
	g.pluginsReg = reg
	g.pluginMgr = plugins.NewRuntimeManager(plugins.RuntimeManagerConfig{
		Registry:       reg,
		GetSecret:      g.secrets.Get,
		OnStateChanged: g.publishPluginsSync,
	})
	g.registerBuiltinPluginRuntimes()
	g.pluginMgr.SyncAll()
	return nil
}

func (g *Gateway) closeStageCSubsystems() {
	if g.pluginMgr != nil {
		if err := g.pluginMgr.Close(); err != nil {
			slog.Debug("plugin runtime manager close error", "err", err)
		}
	}
	if g.bridgeIndex != nil {
		if err := g.bridgeIndex.Close(); err != nil {
			slog.Debug("bridge index close error", "err", err)
		}
	}
}

func (g *Gateway) resolveSandboxRootPath() string {
	if g.cfg.Policy != nil {
		snap := g.cfg.Policy.Snapshot()
		if root := strings.TrimSpace(snap.RootPath); root != "" {
			return root
		}
	}
	if strings.TrimSpace(g.cfg.UserHome) != "" {
		return sandbox.DefaultSandboxRoot(g.cfg.UserHome)
	}
	return g.cfg.SolirHome
}

func (g *Gateway) registerExtensibilityHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_HOOKS_LIST] = g.opHooksList
	g.handlers[clefpb.ClefOp_CLEF_OP_HOOKS_RELOAD] = g.opHooksReload
	g.handlers[clefpb.ClefOp_CLEF_OP_HOOKS_TEST] = g.opHooksTest
	g.handlers[clefpb.ClefOp_CLEF_OP_AUTOMATIONS_RUN_HISTORY] = g.opAutomationsRunHistory
	g.handlers[clefpb.ClefOp_CLEF_OP_PLUGINS_LIST] = g.opPluginsList
	g.handlers[clefpb.ClefOp_CLEF_OP_PLUGINS_INSTALL] = g.opPluginsInstall
	g.handlers[clefpb.ClefOp_CLEF_OP_PLUGINS_UPDATE] = g.opPluginsUpdate
	g.handlers[clefpb.ClefOp_CLEF_OP_PLUGINS_TOGGLE] = g.opPluginsToggle
	g.handlers[clefpb.ClefOp_CLEF_OP_PLUGINS_REMOVE] = g.opPluginsRemove
	g.handlers[clefpb.ClefOp_CLEF_OP_PLUGINS_CONFIGURE] = g.opPluginsConfigure
	g.handlers[clefpb.ClefOp_CLEF_OP_PLUGINS_TEST_CONNECTION] = g.opPluginsTestConnection
	g.handlers[clefpb.ClefOp_CLEF_OP_PLUGINS_RECONNECT] = g.opPluginsReconnect
	g.handlers[clefpb.ClefOp_CLEF_OP_PLUGINS_ACTION] = g.opPluginsAction
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_TAKEOVER_LOCAL] = g.opSessionTakeoverLocal
	g.handlers[clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_PREVIEW] = g.opConfigImportPreview
	g.handlers[clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_APPLY] = g.opConfigImportApply
}

func (g *Gateway) HooksEngine() *hooks.Engine {
	return g.hooksEngine
}

func (g *Gateway) AutomationScheduler() *automations.Scheduler {
	return g.autoScheduler
}

func (g *Gateway) PluginRegistry() *plugins.Registry {
	return g.pluginsReg
}

func (g *Gateway) PluginRuntimeManager() *plugins.RuntimeManager {
	return g.pluginMgr
}

func (g *Gateway) BridgeIndex() *bridgeindex.Store {
	return g.bridgeIndex
}

func (g *Gateway) resolveProjectDir(projectID string) string {
	pid := strings.TrimSpace(projectID)
	if pid == "" {
		return g.resolveSandboxRootPath()
	}
	g.stateMu.RLock()
	proj := g.projectsMeta[pid]
	g.stateMu.RUnlock()
	if proj != nil && strings.TrimSpace(proj.GetDir()) != "" {
		return strings.TrimSpace(proj.GetDir())
	}
	return g.resolveSandboxRootPath()
}

func (g *Gateway) publishHooksSync(resp *clefpb.HooksListResponse) {
	if resp == nil {
		return
	}
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_EXTENSIBILITY,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_HOOKS_UPDATED,
		"",
		resp,
	)
}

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

func (g *Gateway) publishAutomationRunSync(rec *clefpb.AutomationRunRecord) {
	if rec == nil {
		return
	}
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_EXTENSIBILITY,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_AUTOMATION_RUN_RECORDED,
		rec.GetSessionId(),
		rec,
	)
}

func (g *Gateway) opHooksList(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.HooksListRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	if g.hooksEngine == nil {
		return &clefpb.HooksListResponse{}, nil
	}
	projectDir := g.resolveProjectDir(in.GetProjectId())
	items, cfgPath, err := g.hooksEngine.ListHooks(in.GetProjectId(), projectDir)
	if err != nil {
		return nil, err
	}
	return &clefpb.HooksListResponse{Hooks: items, ConfigPath: cfgPath}, nil
}

func (g *Gateway) opHooksReload(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.HooksReloadRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	if g.hooksEngine == nil {
		return &clefpb.HooksListResponse{}, nil
	}
	projectDir := g.resolveProjectDir(in.GetProjectId())
	items, cfgPath, err := g.hooksEngine.Reload(in.GetProjectId(), projectDir)
	if err != nil {
		return nil, err
	}
	resp := &clefpb.HooksListResponse{Hooks: items, ConfigPath: cfgPath}
	g.publishHooksSync(resp)
	return resp, nil
}

func (g *Gateway) opHooksTest(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.HooksTestRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.hooksEngine == nil {
		return nil, errors.New("hooks engine is not initialized")
	}
	projectDir := g.resolveProjectDir(in.GetProjectId())
	return g.hooksEngine.TestHook(ctx, in.GetProjectId(), projectDir, in.GetHookId(), in.GetSampleInputJson())
}

func (g *Gateway) opAutomationsRunHistory(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.AutomationRunHistoryRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	if g.autoScheduler == nil {
		return &clefpb.AutomationRunHistoryResponse{}, nil
	}
	return g.autoScheduler.ListHistory(in.GetAutomationId(), int(in.GetLimit())), nil
}

func (g *Gateway) opPluginsList(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	if g.pluginsReg == nil {
		return &clefpb.PluginsListResponse{}, nil
	}
	return &clefpb.PluginsListResponse{Plugins: g.enrichedPluginList()}, nil
}

func (g *Gateway) opPluginsInstall(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PluginInstallRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.pluginsReg == nil {
		return nil, errors.New("plugin registry is not initialized")
	}
	entry, err := g.pluginsReg.Install(&in)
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

func (g *Gateway) opPluginsUpdate(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PluginUpdateRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.pluginsReg == nil {
		return nil, errors.New("plugin registry is not initialized")
	}
	entry, err := g.pluginsReg.Update(&in)
	if err != nil {
		g.publishPluginsSync()
		return nil, err
	}
	if g.pluginMgr != nil {
		g.pluginMgr.OnPluginLifecycleChanged(entry.GetId())
	}
	entry = g.enrichedPluginEntry(entry)
	g.publishPluginsSync()
	return entry, nil
}

func (g *Gateway) opPluginsToggle(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PluginToggleRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.pluginsReg == nil {
		return nil, errors.New("plugin registry is not initialized")
	}
	entry, err := g.pluginsReg.Toggle(in.GetPluginId(), in.GetEnabled())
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

func (g *Gateway) opPluginsRemove(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PluginRemoveRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.pluginsReg == nil {
		return nil, errors.New("plugin registry is not initialized")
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
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.pluginsReg == nil {
		return nil, errors.New("plugin registry is not initialized")
	}
	entry, err := g.pluginsReg.Configure(in.GetPluginId(), in.GetConfigValues())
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

func (g *Gateway) opPluginsAction(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PluginActionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.pluginMgr == nil {
		return nil, errors.New("plugin runtime manager is not initialized")
	}
	return g.pluginMgr.HandleAction(ctx, &in)
}

func (g *Gateway) opSessionTakeoverLocal(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SessionTakeoverLocalRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	if sid == "" {
		return nil, errors.New("session_id is required")
	}
	g.stateMu.Lock()
	orig, ok := g.sessionsMeta[sid]
	var sess *clefpb.Session
	if ok {
		sess = proto.Clone(orig).(*clefpb.Session)
		sess.ReturnRouteActive = false
		sess.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		g.sessionsMeta[sid] = sess
	}
	g.stateMu.Unlock()
	if !ok {
		return nil, fmt.Errorf("session %q not found", sid)
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, sess)
	return sess, nil
}

func (g *Gateway) currentDiscoveryGrant() sandbox.DiscoveryGrant {
	if g.cfg.Policy == nil {
		return sandbox.DiscoveryGrant{}
	}
	grant, ok := g.cfg.Policy.DiscoveryGrant()
	if !ok {
		return sandbox.DiscoveryGrant{}
	}
	return grant
}

func (g *Gateway) opConfigImportPreview(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ConfigImportPreviewRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	return localenv.PreviewConfigImport(g.cfg.UserHome, g.cfg.SolirHome, in.GetSources(), g.currentDiscoveryGrant()), nil
}

func (g *Gateway) opConfigImportApply(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ConfigImportApplyRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	targetDir := ""
	if pid := strings.TrimSpace(in.GetTargetProjectId()); pid != "" {
		targetDir = g.resolveProjectDir(pid)
	}
	resp, err := localenv.ApplyConfigImport(
		g.cfg.UserHome,
		g.cfg.SolirHome,
		targetDir,
		in.GetCandidateIds(),
		g.currentDiscoveryGrant(),
	)
	if err != nil {
		return nil, err
	}
	if g.hooksEngine != nil {
		if items, cfgPath, reloadErr := g.hooksEngine.Reload(in.GetTargetProjectId(), g.resolveProjectDir(in.GetTargetProjectId())); reloadErr == nil {
			g.publishHooksSync(&clefpb.HooksListResponse{Hooks: items, ConfigPath: cfgPath})
		}
	}
	return resp, nil
}
