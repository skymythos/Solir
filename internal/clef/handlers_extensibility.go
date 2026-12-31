package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/automations"
	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	ghplugin "github.com/SkyMythos-ai/skybot/internal/plugins/github"
	"github.com/SkyMythos-ai/skybot/internal/plugins/messaging"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func (g *Gateway) initExtensions() error {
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
	g.migrateLegacyIMChannels()
	g.pluginMgr.SyncAll()
	return nil
}

func (g *Gateway) registerBuiltinPluginRuntimes() {
	if g.pluginMgr == nil {
		return
	}
	limiter := &ghplugin.MergeSyncLimiter{}
	ghRuntime := ghplugin.NewRuntime(ghplugin.RuntimeConfig{
		BridgeIndex: g.bridgeIndex,
		ResolveCLIToken: func(ctx context.Context, host string) (string, bool) {
			return tools.ResolveGitHubCLIToken(ctx, host, g.currentDiscoveryGrant())
		},
		OnSessionPRsChanged: g.updateSessionBoundPRs,
		ObserveThread:       g.observeThreadPR,
		OnPRWatchEvent:      g.handleGitHubPRWatchEvent,
		RepairEnabled:       g.repairEnabled,
		OnRepairCandidate:   g.handleRepairCandidate,
		OnPRMerged: func(sessionID string, ref ghplugin.PRRef, baseBranch string) {
			g.handleGitHubPRMerged(limiter, sessionID, ref, baseBranch)
		},
		OnStatusChanged: g.publishPluginsSync,
	})
	g.pluginMgr.RegisterRuntime(ghRuntime)
	messaging.Register(g.pluginMgr, messaging.Callbacks{
		Index: g.bridgeIndex,
		Inbound: func(ctx context.Context, ev plugins.IMInboundEvent) error {
			_, err := g.handleIMInboundEvent(ctx, ev)
			return err
		},
		CardAction:    g.handlePluginIMCardAction,
		RouteBound:    g.markSessionIMRouteBound,
		StatusChanged: g.publishPluginsSync,
	})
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
	g.handlers[clefpb.ClefOp_CLEF_OP_FILE_VIEWER] = g.opFileViewer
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
	g.handlers[clefpb.ClefOp_CLEF_OP_PLUGINS_RUN_ACTION] = g.opPluginsRunAction
	g.handlers[clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_PREVIEW] = g.opConfigImportPreview
	g.handlers[clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_APPLY] = g.opConfigImportApply
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_PREVIEW] = g.opSessionImportPreview
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_APPLY] = g.opSessionImportApply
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

func (g *Gateway) listProjectHooks(req *clefpb.RpcRequest, in projectRequest, reload bool) (proto.Message, error) {
	if err := proto.Unmarshal(req.GetPayload(), in); err != nil {
		return nil, err
	}
	if g.hooksEngine == nil {
		return &clefpb.HooksListResponse{}, nil
	}
	read := g.hooksEngine.ListHooks
	if reload {
		read = g.hooksEngine.Reload
	}
	pid := in.GetProjectId()
	items, cfgPath, err := read(pid, g.resolveProjectDir(pid))
	if err != nil {
		return nil, err
	}
	resp := &clefpb.HooksListResponse{Hooks: items, ConfigPath: cfgPath}
	if reload {
		g.publishHooksSync(resp)
	}
	return resp, nil
}

func (g *Gateway) opHooksList(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.HooksListRequest
	return g.listProjectHooks(req, &in, false)
}

func (g *Gateway) opHooksReload(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.HooksReloadRequest
	return g.listProjectHooks(req, &in, true)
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
