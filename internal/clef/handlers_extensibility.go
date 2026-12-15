package clef

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/automations"
	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const (
	pluginActionDefaultTimeout = 30 * time.Second
	maxPluginActionArgs        = 64
	maxPluginActionPayloadSize = 64 * 1024
	maxPluginActionOutputBytes = 256 * 1024
	pluginA2UILinePrefix       = "SOLIR_A2UI_JSON:"
)

type pluginExitCoder interface {
	ExitCode() int
}

type parsedPluginRunAction struct {
	PluginID    string
	PanelID     string
	Action      string
	ProjectID   string
	Args        []string
	PayloadJSON string
}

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
	g.initIMManager()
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
	g.handlers[clefpb.ClefOp_CLEF_OP_PLUGINS_RUN_ACTION] = g.opPluginsRunAction
	g.handlers[clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_PREVIEW] = g.opConfigImportPreview
	g.handlers[clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_APPLY] = g.opConfigImportApply
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_PREVIEW] = g.opSessionImportPreview
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_APPLY] = g.opSessionImportApply
	g.registerIMHandlers()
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

func (g *Gateway) publishPluginActionSync(resp *clefpb.PluginRunActionResponse) {
	if resp == nil {
		return
	}
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_EXTENSIBILITY,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_PLUGIN_ACTION_RESULT,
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

func (g *Gateway) opPluginsRunAction(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	parsed, err := parsePluginRunActionRequest(req.GetPayload())
	if err != nil {
		return nil, err
	}
	if g.pluginsReg == nil {
		return nil, errors.New("plugin registry is not initialized")
	}
	resolvedPanelID, err := g.pluginsReg.ResolvePanelAction(parsed.PluginID, parsed.PanelID, parsed.Action)
	if err != nil {
		return nil, err
	}
	workDir := g.resolveProjectDir(parsed.ProjectID)
	scrubbedPayload := g.scrubPluginText(parsed.PayloadJSON)

	runCtx := ctx
	var cancel context.CancelFunc
	if _, hasDeadline := runCtx.Deadline(); !hasDeadline {
		runCtx, cancel = context.WithTimeout(runCtx, pluginActionDefaultTimeout)
		defer cancel()
	}

	workerCtx := plugins.WithWorkerEnv(runCtx, map[string]string{
		"SOLIR_PLUGIN_ACTION":       parsed.Action,
		"SOLIR_PLUGIN_PANEL_ID":     resolvedPanelID,
		"SOLIR_PLUGIN_PAYLOAD_JSON": scrubbedPayload,
	})
	workerArgs := make([]string, 0, 1+len(parsed.Args))
	workerArgs = append(workerArgs, parsed.Action)
	workerArgs = append(workerArgs, parsed.Args...)

	start := time.Now()
	stdout, stderr, runErr := g.pluginsReg.RunWorker(workerCtx, parsed.PluginID, workDir, workerArgs)
	durationMs := time.Since(start).Milliseconds()

	exitCode, timedOut, fatalErr := resolvePluginExitCode(runCtx, runErr)
	if fatalErr != nil {
		return nil, fatalErr
	}
	scrubbedStdout := g.scrubPluginText(truncatePluginOutput(stdout))
	scrubbedStderr := g.scrubPluginText(truncatePluginOutput(stderr))
	if timedOut && strings.TrimSpace(scrubbedStderr) == "" {
		scrubbedStderr = "plugin action timed out"
	}

	resp := &clefpb.PluginRunActionResponse{
		PluginId:        parsed.PluginID,
		PanelId:         resolvedPanelID,
		Action:          parsed.Action,
		ExitCode:        exitCode,
		Stdout:          scrubbedStdout,
		Stderr:          scrubbedStderr,
		A2UiSurfaceJson: extractPluginA2UISurfaceJSON(scrubbedStdout),
		DurationMs:      durationMs,
	}
	g.publishPluginActionSync(resp)
	return resp, nil
}

func (g *Gateway) scrubPluginText(raw string) string {
	if g.scrubber == nil || raw == "" {
		return raw
	}
	return g.scrubber.ScrubString(raw)
}

func parsePluginRunActionRequest(raw []byte) (parsedPluginRunAction, error) {
	var in clefpb.PluginRunActionRequest
	if err := proto.Unmarshal(raw, &in); err != nil {
		return parsedPluginRunAction{}, err
	}
	pluginID := strings.TrimSpace(in.GetPluginId())
	if pluginID == "" || strings.ContainsAny(pluginID, "\x00\r\n") {
		return parsedPluginRunAction{}, errors.New("valid plugin_id is required")
	}
	action := strings.TrimSpace(in.GetAction())
	if action == "" || strings.ContainsAny(action, "\x00\r\n") {
		return parsedPluginRunAction{}, errors.New("valid action is required")
	}
	panelID := strings.TrimSpace(in.GetPanelId())
	if strings.ContainsAny(panelID, "\x00\r\n") {
		return parsedPluginRunAction{}, errors.New("invalid panel_id")
	}
	args, err := sanitizePluginActionArgs(in.GetArgs())
	if err != nil {
		return parsedPluginRunAction{}, err
	}
	payloadJSON, err := normalizePluginActionPayloadJSON(in.GetPayloadJson())
	if err != nil {
		return parsedPluginRunAction{}, err
	}
	return parsedPluginRunAction{
		PluginID:    pluginID,
		PanelID:     panelID,
		Action:      action,
		ProjectID:   strings.TrimSpace(in.GetProjectId()),
		Args:        args,
		PayloadJSON: payloadJSON,
	}, nil
}

func sanitizePluginActionArgs(raw []string) ([]string, error) {
	if len(raw) > maxPluginActionArgs {
		return nil, fmt.Errorf("plugin action args exceed max count %d", maxPluginActionArgs)
	}
	if len(raw) == 0 {
		return nil, nil
	}
	out := make([]string, 0, len(raw))
	for _, arg := range raw {
		if strings.ContainsRune(arg, '\x00') {
			return nil, errors.New("plugin action arg contains null byte")
		}
		out = append(out, arg)
	}
	return out, nil
}

func normalizePluginActionPayloadJSON(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "{}", nil
	}
	if len(trimmed) > maxPluginActionPayloadSize {
		return "", fmt.Errorf("payload_json exceeds %d bytes", maxPluginActionPayloadSize)
	}
	if !json.Valid([]byte(trimmed)) {
		return "", errors.New("payload_json must be valid JSON")
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, []byte(trimmed)); err != nil {
		return "", fmt.Errorf("compact payload_json: %w", err)
	}
	return compact.String(), nil
}

func resolvePluginExitCode(runCtx context.Context, runErr error) (int32, bool, error) {
	if runErr == nil {
		return 0, false, nil
	}
	if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
		return -1, true, nil
	}
	var exitErr pluginExitCoder
	if errors.As(runErr, &exitErr) {
		return clampInt32(exitErr.ExitCode()), false, nil
	}
	return -1, false, runErr
}

func truncatePluginOutput(raw string) string {
	if len(raw) <= maxPluginActionOutputBytes {
		return raw
	}
	return raw[:maxPluginActionOutputBytes]
}

func extractPluginA2UISurfaceJSON(stdout string) string {
	if prefixed := extractPrefixedA2UIJSON(stdout); prefixed != "" {
		return prefixed
	}
	return extractStructuredA2UIJSON(stdout)
}

func extractPrefixedA2UIJSON(stdout string) string {
	found := ""
	for _, line := range strings.Split(strings.ReplaceAll(stdout, "\r\n", "\n"), "\n") {
		trimmed := strings.TrimSpace(line)
		if !strings.HasPrefix(trimmed, pluginA2UILinePrefix) {
			continue
		}
		candidate := strings.TrimSpace(strings.TrimPrefix(trimmed, pluginA2UILinePrefix))
		if compacted := compactValidJSON(candidate); compacted != "" {
			found = compacted
		}
	}
	return found
}

func extractStructuredA2UIJSON(stdout string) string {
	trimmed := strings.TrimSpace(stdout)
	if trimmed == "" {
		return ""
	}
	if surface := extractA2UIFromJSONObject(trimmed); surface != "" {
		return surface
	}
	found := ""
	for _, line := range strings.Split(strings.ReplaceAll(trimmed, "\r\n", "\n"), "\n") {
		if surface := extractA2UIFromJSONObject(strings.TrimSpace(line)); surface != "" {
			found = surface
		}
	}
	return found
}

func extractA2UIFromJSONObject(candidate string) string {
	if !strings.HasPrefix(candidate, "{") || !json.Valid([]byte(candidate)) {
		return ""
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(candidate), &obj); err != nil || obj == nil {
		return ""
	}
	for _, key := range []string{"a2ui_surface_json", "a2uiSurfaceJson"} {
		if rawVal, ok := obj[key]; ok {
			if encoded := encodeA2UIFieldValue(rawVal); encoded != "" {
				return encoded
			}
		}
	}
	if _, hasSurface := obj["surface"]; hasSurface {
		return compactValidJSON(candidate)
	}
	if _, hasCreate := obj["createSurface"]; hasCreate {
		return compactValidJSON(candidate)
	}
	return ""
}

func encodeA2UIFieldValue(val any) string {
	if strVal, ok := val.(string); ok {
		return compactValidJSON(strVal)
	}
	if val == nil {
		return ""
	}
	raw, err := json.Marshal(val)
	if err != nil {
		return ""
	}
	return string(raw)
}

func compactValidJSON(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || !json.Valid([]byte(trimmed)) {
		return ""
	}
	var buf bytes.Buffer
	if err := json.Compact(&buf, []byte(trimmed)); err != nil {
		return ""
	}
	return buf.String()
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

var importedSessionsFileMu sync.Mutex

type importedSessionsManifest struct {
	Version int                              `json:"version"`
	Entries map[string]importedSessionRecord `json:"entries"`
}

type importedSessionRecord struct {
	CandidateID string `json:"candidateId"`
	Source      string `json:"source"`
	SessionID   string `json:"sessionId"`
	SourcePath  string `json:"sourcePath"`
	ImportedAt  string `json:"importedAt"`
}

func (g *Gateway) opSessionImportPreview(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if conn == nil || !isLocalIPCTransport(conn.peer.Transport) {
		return nil, fmt.Errorf("local native host transport required: %w", fs.ErrPermission)
	}
	var in clefpb.SessionImportPreviewRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	grant := g.currentDiscoveryGrant()
	if !grant.AllowsPathScan() || strings.TrimSpace(g.cfg.UserHome) == "" {
		return &clefpb.SessionImportPreviewResponse{DiscoveryGranted: false}, nil
	}
	importedIDs := loadImportedSessionIDSet(g.cfg.SolirHome)
	candidates, err := localenv.PreviewExternalSessions(g.cfg.UserHome, grant, in.GetSources(), importedIDs)
	if err != nil {
		return nil, err
	}
	pbCandidates := make([]*clefpb.ExternalSessionCandidate, 0, len(candidates))
	for _, cand := range candidates {
		pbCandidates = append(pbCandidates, &clefpb.ExternalSessionCandidate{
			Id:              cand.ID,
			Source:          cand.Source,
			Title:           g.scrubPluginText(cand.Title),
			SourcePath:      cand.SourcePath,
			ProjectCwd:      cand.ProjectCWD,
			MessageCount:    cand.MessageCount,
			Preview:         g.scrubPluginText(cand.Preview),
			UpdatedAtUnix:   cand.UpdatedAtUnix,
			AlreadyImported: cand.AlreadyImported,
		})
	}
	return &clefpb.SessionImportPreviewResponse{
		Candidates:       pbCandidates,
		DiscoveryGranted: true,
	}, nil
}

func (g *Gateway) opSessionImportApply(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	in, grant, err := g.parseSessionImportApplyPreconditions(conn, req)
	if err != nil {
		return nil, err
	}
	importedIDs, err := loadImportedSessionIDSetStrict(g.cfg.SolirHome)
	if err != nil {
		return nil, err
	}

	resp := &clefpb.SessionImportApplyResponse{}
	seenInBatch := make(map[string]bool, len(in.GetCandidateIds()))
	for _, rawID := range in.GetCandidateIds() {
		cid := strings.TrimSpace(rawID)
		if cid == "" {
			continue
		}
		if importedIDs[cid] || seenInBatch[cid] {
			resp.SkippedCount++
			continue
		}
		seenInBatch[cid] = true
		sessID, warnMsg, applyErr := g.importSingleExternalSession(ctx, grant, cid, in.GetTargetProjectId())
		if applyErr != nil {
			return nil, applyErr
		}
		if warnMsg != "" {
			resp.SkippedCount++
			resp.Warnings = append(resp.Warnings, warnMsg)
			continue
		}
		importedIDs[cid] = true
		resp.ImportedCount++
		resp.CreatedSessionIds = append(resp.CreatedSessionIds, sessID)
	}
	return resp, nil
}

func (g *Gateway) parseSessionImportApplyPreconditions(
	conn *peerConn,
	req *clefpb.RpcRequest,
) (*clefpb.SessionImportApplyRequest, sandbox.DiscoveryGrant, error) {
	if conn == nil || !isLocalIPCTransport(conn.peer.Transport) {
		return nil, sandbox.DiscoveryGrant{}, fmt.Errorf("local native host transport required: %w", fs.ErrPermission)
	}
	var in clefpb.SessionImportApplyRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, sandbox.DiscoveryGrant{}, err
		}
	}
	grant := g.currentDiscoveryGrant()
	if !grant.AllowsPathScan() {
		return nil, sandbox.DiscoveryGrant{}, errors.New("host discovery permission has not been granted")
	}
	if strings.TrimSpace(g.cfg.UserHome) == "" {
		return nil, sandbox.DiscoveryGrant{}, errors.New("user home directory is required to import external sessions")
	}
	if g.cfg.Sessions == nil {
		return nil, sandbox.DiscoveryGrant{}, errors.New("sessionlog unavailable")
	}
	return &in, grant, nil
}

func (g *Gateway) importSingleExternalSession(
	ctx context.Context,
	grant sandbox.DiscoveryGrant,
	candidateID, requestedProjectID string,
) (string, string, error) {
	cand, msgs, err := localenv.LoadExternalSessionMessages(g.cfg.UserHome, grant, candidateID, nil)
	if err != nil {
		return "", fmt.Sprintf("skip %s: %v", candidateID, err), nil
	}
	if len(msgs) == 0 {
		return "", fmt.Sprintf("skip %s: no importable messages", candidateID), nil
	}
	projectID := g.resolveImportTargetProjectID(requestedProjectID, cand.ProjectCWD)
	toolID := externalSourceToCLI(cand.Source)
	sess, err := g.createSessionInternal(ctx, &clefpb.CreateSessionRequest{
		Title:     g.scrubPluginText(cand.Title),
		ProjectId: projectID,
		ToolId:    toolID,
	})
	if err != nil {
		return "", "", err
	}
	lastSeq, eventCount, err := g.appendImportedSessionMessages(sess, projectID, toolID, candidateID, msgs)
	if err != nil {
		return "", "", err
	}
	updated := g.finalizeImportedSessionMeta(sess.GetId(), lastSeq, eventCount)
	if err := saveImportedSessionEntry(g.cfg.SolirHome, importedSessionRecord{
		CandidateID: candidateID,
		Source:      cand.Source,
		SessionID:   sess.GetId(),
		SourcePath:  cand.SourcePath,
		ImportedAt:  time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		return "", "", err
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sess.GetId(), updated)
	return sess.GetId(), "", nil
}

func (g *Gateway) appendImportedSessionMessages(
	sess *clefpb.Session,
	projectID, toolID, candidateID string,
	msgs []localenv.ImportedSessionMessage,
) (int64, int32, error) {
	var lastSeq int64
	for idx, msg := range msgs {
		evType, role := importedMessageTypeAndRole(msg.Role)
		payload := map[string]any{
			"role":    role,
			"content": g.scrubPluginText(msg.Content),
			"cli":     toolID,
		}
		if msg.TimestampUnix > 0 {
			payload["importedTimestampUnix"] = msg.TimestampUnix
		}
		env, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID:      sess.GetId(),
			Title:          sess.GetTitle(),
			ProjectID:      projectID,
			CLI:            toolID,
			Type:           evType,
			BlockID:        fmt.Sprintf("blk-imp-%d-%s", idx+1, role),
			BlockKind:      sessionlog.BlockText,
			IdempotencyKey: fmt.Sprintf("session-import:%s:%d", candidateID, idx),
			Payload:        payload,
		})
		if err != nil {
			return 0, 0, err
		}
		if env.Seq > lastSeq {
			lastSeq = env.Seq
		}
	}
	return lastSeq, clampInt32(len(msgs)), nil
}

func (g *Gateway) finalizeImportedSessionMeta(sessionID string, lastSeq int64, eventCount int32) *clefpb.Session {
	var updated *clefpb.Session
	g.stateMu.Lock()
	if orig, ok := g.sessionsMeta[sessionID]; ok {
		cloned := proto.Clone(orig).(*clefpb.Session)
		cloned.LastSeq = lastSeq
		cloned.EventCount = eventCount
		cloned.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		g.sessionsMeta[sessionID] = cloned
		updated = proto.Clone(cloned).(*clefpb.Session)
	}
	g.stateMu.Unlock()
	g.savePersistedState()
	return updated
}

func (g *Gateway) resolveImportTargetProjectID(requestedProjectID, projectCWD string) string {
	if trimmed := strings.TrimSpace(requestedProjectID); trimmed != "" {
		return trimmed
	}
	targetPath := canonicalMatchPath(projectCWD)
	if targetPath == "" {
		return ""
	}
	g.stateMu.RLock()
	var matches []string
	for id, proj := range g.projectsMeta {
		if projectMatchesCWD(proj, targetPath) {
			matches = append(matches, id)
		}
	}
	g.stateMu.RUnlock()
	if len(matches) == 0 {
		return ""
	}
	slices.Sort(matches)
	return matches[0]
}

func projectMatchesCWD(proj *clefpb.Project, canonicalCWD string) bool {
	if proj == nil {
		return false
	}
	if canonicalMatchPath(proj.GetDir()) == canonicalCWD {
		return true
	}
	for _, dir := range proj.GetDirs() {
		if canonicalMatchPath(dir) == canonicalCWD {
			return true
		}
	}
	return false
}

func canonicalMatchPath(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(trimmed); err == nil {
		return filepath.Clean(resolved)
	}
	return filepath.Clean(trimmed)
}

func externalSourceToCLI(source string) string {
	switch strings.ToLower(strings.TrimSpace(source)) {
	case "claude":
		return "claude"
	case "codex":
		return "codex"
	case "antigravity", "agy":
		return "agy"
	default:
		return "claude"
	}
}

func importedMessageTypeAndRole(role string) (string, string) {
	if strings.EqualFold(strings.TrimSpace(role), "user") {
		return "chat.prompt", "user"
	}
	return "chat.assistant", "assistant"
}

func importedSessionsManifestPath(solirHome string) string {
	return filepath.Join(strings.TrimSpace(solirHome), "meta", "imported_sessions.json")
}

func loadImportedSessionIDSet(solirHome string) map[string]bool {
	ids, err := loadImportedSessionIDSetStrict(solirHome)
	if err != nil {
		return make(map[string]bool)
	}
	return ids
}

func loadImportedSessionIDSetStrict(solirHome string) (map[string]bool, error) {
	importedSessionsFileMu.Lock()
	defer importedSessionsFileMu.Unlock()
	manifest, err := readImportedSessionsManifestLocked(solirHome)
	if err != nil {
		return nil, err
	}
	out := make(map[string]bool, len(manifest.Entries))
	for id := range manifest.Entries {
		out[id] = true
	}
	return out, nil
}

func saveImportedSessionEntry(solirHome string, rec importedSessionRecord) error {
	if strings.TrimSpace(solirHome) == "" {
		return errors.New("solir home directory is required to persist imported sessions")
	}
	importedSessionsFileMu.Lock()
	defer importedSessionsFileMu.Unlock()
	manifest, err := readImportedSessionsManifestLocked(solirHome)
	if err != nil {
		return err
	}
	manifest.Entries[rec.CandidateID] = rec
	raw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal imported sessions manifest: %w", err)
	}
	raw = append(raw, '\n')
	if err := writeMetaFileAtomic0600(importedSessionsManifestPath(solirHome), raw); err != nil {
		return fmt.Errorf("write imported sessions manifest: %w", err)
	}
	return nil
}

func readImportedSessionsManifestLocked(solirHome string) (importedSessionsManifest, error) {
	manifest := importedSessionsManifest{
		Version: 1,
		Entries: make(map[string]importedSessionRecord),
	}
	cleanHome := strings.TrimSpace(solirHome)
	if cleanHome == "" {
		return manifest, nil
	}
	raw, err := os.ReadFile(importedSessionsManifestPath(cleanHome))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return manifest, nil
		}
		return manifest, fmt.Errorf("read imported sessions manifest: %w", err)
	}
	if strings.TrimSpace(string(raw)) == "" {
		return manifest, nil
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return manifest, fmt.Errorf("parse imported sessions manifest: %w", err)
	}
	if manifest.Version == 0 {
		manifest.Version = 1
	}
	if manifest.Entries == nil {
		manifest.Entries = make(map[string]importedSessionRecord)
	}
	return manifest, nil
}

func writeMetaFileAtomic0600(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmpFile, err := os.CreateTemp(dir, ".imported-sessions-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	committed := false
	defer func() {
		if !committed {
			_ = tmpFile.Close()
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmpFile.Chmod(0o600); err != nil {
		return err
	}
	if _, err := tmpFile.Write(data); err != nil {
		return err
	}
	if err := tmpFile.Sync(); err != nil {
		return err
	}
	if err := tmpFile.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	committed = true
	return nil
}
