package clef

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/automations"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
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

	reg, err := plugins.OpenRegistry(plugins.RegistryConfig{
		SolirHome:     g.cfg.SolirHome,
		TrustLedger:   g.trustLedger,
		SandboxDriver: g.cfg.Driver,
		SandboxLayout: layout,
		UserHome:      g.cfg.UserHome,
	})
	if err != nil {
		return err
	}
	g.pluginsReg = reg
	g.initIMManager()
	return nil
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
	g.handlers[clefpb.ClefOp_CLEF_OP_PLUGINS_RUN_ACTION] = g.opPluginsRunAction
	g.handlers[clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_PREVIEW] = g.opConfigImportPreview
	g.handlers[clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_APPLY] = g.opConfigImportApply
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

func (g *Gateway) publishPluginsSync() {
	if g.pluginsReg == nil {
		return
	}
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_EXTENSIBILITY,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_PLUGINS_UPDATED,
		"",
		&clefpb.PluginsListResponse{Plugins: g.pluginsReg.List()},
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
	return &clefpb.PluginsListResponse{Plugins: g.pluginsReg.List()}, nil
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
		g.publishPluginsSync()
	}
	return &clefpb.PluginRemoveResponse{
		PluginId: strings.TrimSpace(in.GetPluginId()),
		Removed:  removed,
	}, nil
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
