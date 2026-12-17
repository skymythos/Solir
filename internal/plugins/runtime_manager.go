package plugins

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"sync/atomic"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/piruntime"
)

type RuntimeManagerConfig struct {
	Registry       *Registry
	GetSecret      func(key string) (string, bool)
	OnStateChanged func()
}

type RuntimeManager struct {
	reg       *Registry
	getSecret func(key string) (string, bool)
	onChanged func()

	mu            sync.RWMutex
	runtimes      map[string]PluginRuntime
	running       map[string]bool
	toolIndex     map[string]PluginToolSpec
	toolsRevision atomic.Uint64

	ctx    context.Context
	cancel context.CancelFunc
}

func NewRuntimeManager(cfg RuntimeManagerConfig) *RuntimeManager {
	ctx, cancel := context.WithCancel(context.Background())
	getSecret := cfg.GetSecret
	if getSecret == nil {
		getSecret = func(string) (string, bool) { return "", false }
	}
	return &RuntimeManager{
		reg:       cfg.Registry,
		getSecret: getSecret,
		onChanged: cfg.OnStateChanged,
		runtimes:  make(map[string]PluginRuntime),
		running:   make(map[string]bool),
		toolIndex: make(map[string]PluginToolSpec),
		ctx:       ctx,
		cancel:    cancel,
	}
}

func (m *RuntimeManager) RegisterRuntime(rt PluginRuntime) {
	if m == nil || rt == nil {
		return
	}
	id := strings.TrimSpace(rt.ID())
	if id == "" {
		return
	}
	m.mu.Lock()
	m.runtimes[id] = rt
	m.mu.Unlock()
	m.OnPluginLifecycleChanged(id)
}

func (m *RuntimeManager) SyncAll() {
	if m == nil {
		return
	}
	m.mu.RLock()
	ids := make([]string, 0, len(m.runtimes))
	for id := range m.runtimes {
		ids = append(ids, id)
	}
	m.mu.RUnlock()
	slices.Sort(ids)

	changed := false
	for _, id := range ids {
		if m.syncOne(id, false) {
			changed = true
		}
	}
	if m.rebuildToolIndex() || changed {
		m.toolsRevision.Add(1)
	}
}

func (m *RuntimeManager) OnSecretsUpdated() {
	if m == nil {
		return
	}
	m.mu.RLock()
	ids := make([]string, 0, len(m.runtimes))
	for id := range m.runtimes {
		ids = append(ids, id)
	}
	m.mu.RUnlock()
	slices.Sort(ids)

	anyChanged := false
	for _, id := range ids {
		if m.syncOne(id, true) {
			anyChanged = true
		}
	}
	if m.rebuildToolIndex() {
		m.toolsRevision.Add(1)
		anyChanged = true
	}
	if anyChanged || m.reg.HasInstalledSecretSchema() {
		m.notifyStateChanged()
	}
}

func (m *RuntimeManager) OnPluginLifecycleChanged(pluginID string) {
	if m == nil {
		return
	}
	cleanID := strings.TrimSpace(pluginID)
	if cleanID == "" {
		return
	}
	m.syncOne(cleanID, true)
	if m.rebuildToolIndex() {
		m.toolsRevision.Add(1)
	}
}

func (m *RuntimeManager) syncOne(pluginID string, reconfigureRunning bool) bool {
	m.mu.RLock()
	rt, hasRT := m.runtimes[pluginID]
	wasRunning := m.running[pluginID]
	m.mu.RUnlock()
	if !hasRT || m.reg == nil {
		return false
	}
	cfg, installed, enabled := m.reg.ConfigSnapshot(pluginID)
	shouldRun := installed && enabled
	if !shouldRun {
		if !wasRunning {
			return false
		}
		if err := rt.Stop(); err != nil {
			slog.Debug("stop plugin runtime failed", "plugin", pluginID, "err", err)
		}
		m.mu.Lock()
		m.running[pluginID] = false
		m.mu.Unlock()
		return true
	}
	if wasRunning {
		if reconfigureRunning {
			if err := rt.Reconfigure(m.ctx, cfg, m.getSecret); err != nil {
				slog.Debug("reconfigure plugin runtime failed", "plugin", pluginID, "err", err)
			}
			return true
		}
		return false
	}
	if err := rt.Start(m.ctx, cfg, m.getSecret); err != nil {
		slog.Debug("start plugin runtime failed", "plugin", pluginID, "err", err)
		return false
	}
	m.mu.Lock()
	m.running[pluginID] = true
	m.mu.Unlock()
	return true
}

func (m *RuntimeManager) rebuildToolIndex() bool {
	m.mu.RLock()
	prevNames := sortedToolMapKeys(m.toolIndex)
	runtimes := make([]PluginRuntime, 0, len(m.runtimes))
	for id, rt := range m.runtimes {
		if m.running[id] {
			runtimes = append(runtimes, rt)
		}
	}
	m.mu.RUnlock()

	next := make(map[string]PluginToolSpec)
	for _, rt := range runtimes {
		for _, spec := range rt.Tools() {
			name := strings.TrimSpace(spec.Def.Name)
			if name == "" {
				continue
			}
			spec.PluginID = rt.ID()
			next[name] = spec
		}
	}
	nextNames := sortedToolMapKeys(next)

	m.mu.Lock()
	m.toolIndex = next
	m.mu.Unlock()
	return !slices.Equal(prevNames, nextNames)
}

func sortedToolMapKeys(m map[string]PluginToolSpec) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}

func (m *RuntimeManager) ToolsRevision() uint64 {
	if m == nil {
		return 0
	}
	return m.toolsRevision.Load()
}

func (m *RuntimeManager) ActiveTools() []PluginToolSpec {
	if m == nil {
		return nil
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	names := sortedToolMapKeys(m.toolIndex)
	out := make([]PluginToolSpec, 0, len(names))
	for _, name := range names {
		out = append(out, m.toolIndex[name])
	}
	return out
}

func (m *RuntimeManager) LookupTool(toolName string) (PluginToolSpec, bool) {
	if m == nil {
		return PluginToolSpec{}, false
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	spec, ok := m.toolIndex[strings.TrimSpace(toolName)]
	return spec, ok
}

func (m *RuntimeManager) InvokeTool(ctx context.Context, call PluginToolCall) (piruntime.ToolResult, string, error) {
	if m == nil {
		return piruntime.ToolResult{}, "", errors.New("plugin runtime manager is not initialized")
	}
	spec, ok := m.LookupTool(call.ToolName)
	if !ok {
		return piruntime.ToolResult{}, "", fmt.Errorf("unknown or disabled plugin tool %q", call.ToolName)
	}
	m.mu.RLock()
	rt := m.runtimes[spec.PluginID]
	running := m.running[spec.PluginID]
	m.mu.RUnlock()
	if rt == nil || !running {
		return piruntime.ToolResult{}, "", fmt.Errorf("plugin %q runtime is not active", spec.PluginID)
	}
	res, err := rt.InvokeTool(ctx, call)
	return res, spec.RiskTier, err
}

func (m *RuntimeManager) EnrichEntries(entries []*clefpb.PluginEntry) []*clefpb.PluginEntry {
	if m == nil || len(entries) == 0 {
		return entries
	}
	for _, entry := range entries {
		if entry == nil {
			continue
		}
		entry.RuntimeStatus = m.statusForEntry(entry)
	}
	return entries
}

func (m *RuntimeManager) statusForEntry(entry *clefpb.PluginEntry) *clefpb.PluginRuntimeStatus {
	configuredRefs := m.configuredRefsMap(entry.GetConfigSchema())
	m.mu.RLock()
	rt, hasRT := m.runtimes[entry.GetId()]
	m.mu.RUnlock()
	if hasRT && m.reg != nil {
		return m.runtimeStatusForRegistered(entry, rt, configuredRefs)
	}
	state := clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED
	if entry.GetInstalled() && entry.GetEnabled() {
		state = clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED
	} else if entry.GetInstalled() {
		state = clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED
	}
	return &clefpb.PluginRuntimeStatus{
		State:          state,
		ConfiguredRefs: configuredRefs,
	}
}

func (m *RuntimeManager) runtimeStatusForRegistered(
	entry *clefpb.PluginEntry,
	rt PluginRuntime,
	configuredRefs map[string]bool,
) *clefpb.PluginRuntimeStatus {
	cfg, installed, enabled := m.reg.ConfigSnapshot(entry.GetId())
	st := rt.Status(cfg, m.getSecret)
	if st == nil {
		st = &clefpb.PluginRuntimeStatus{}
	}
	if !installed {
		st.State = clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED
	} else if !enabled {
		st.State = clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED
	}
	st.ConfiguredRefs = configuredRefs
	if len(st.RegisteredTools) == 0 && installed && enabled {
		st.RegisteredTools = toolNamesForSpecs(rt.Tools())
	}
	return st
}

func (m *RuntimeManager) configuredRefsMap(schema []*clefpb.PluginConfigFieldSpec) map[string]bool {
	if len(schema) == 0 {
		return nil
	}
	out := make(map[string]bool)
	for _, field := range schema {
		if field == nil || field.GetKind() != "secret" {
			continue
		}
		ref := strings.TrimSpace(field.GetKeychainRef())
		if ref == "" {
			continue
		}
		val, ok := m.getSecret(ref)
		out[ref] = ok && strings.TrimSpace(val) != ""
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func toolNamesForSpecs(specs []PluginToolSpec) []string {
	if len(specs) == 0 {
		return nil
	}
	out := make([]string, 0, len(specs))
	for _, s := range specs {
		if name := strings.TrimSpace(s.Def.Name); name != "" {
			out = append(out, name)
		}
	}
	slices.Sort(out)
	return out
}

func (m *RuntimeManager) TestConnection(ctx context.Context, pluginID string) (*clefpb.PluginTestConnectionResponse, error) {
	if m == nil || m.reg == nil {
		return nil, errors.New("plugin runtime manager is not initialized")
	}
	cleanID := strings.TrimSpace(pluginID)
	cfg, installed, _ := m.reg.ConfigSnapshot(cleanID)
	if !installed {
		return nil, fmt.Errorf("plugin %q is not installed", cleanID)
	}
	m.mu.RLock()
	rt, hasRT := m.runtimes[cleanID]
	m.mu.RUnlock()
	if !hasRT {
		return &clefpb.PluginTestConnectionResponse{
			PluginId: cleanID,
			Ok:       true,
			State:    clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED,
			Message:  "Plugin ready",
		}, nil
	}
	return rt.TestConnection(ctx, cfg, m.getSecret)
}

func (m *RuntimeManager) Reconnect(ctx context.Context, pluginID string) (*clefpb.PluginEntry, error) {
	if m == nil || m.reg == nil {
		return nil, errors.New("plugin runtime manager is not initialized")
	}
	cleanID := strings.TrimSpace(pluginID)
	cfg, installed, enabled := m.reg.ConfigSnapshot(cleanID)
	if !installed {
		return nil, fmt.Errorf("plugin %q is not installed", cleanID)
	}
	m.mu.RLock()
	rt, hasRT := m.runtimes[cleanID]
	wasRunning := m.running[cleanID]
	m.mu.RUnlock()
	if hasRT && enabled {
		if err := m.restartRuntime(ctx, cleanID, rt, cfg, wasRunning); err != nil {
			return nil, err
		}
	}
	for _, entry := range m.EnrichEntries(m.reg.List()) {
		if entry.GetId() == cleanID {
			return entry, nil
		}
	}
	return nil, fmt.Errorf("plugin %q not found", cleanID)
}

func (m *RuntimeManager) restartRuntime(
	ctx context.Context,
	pluginID string,
	rt PluginRuntime,
	cfg map[string]string,
	wasRunning bool,
) error {
	if wasRunning {
		if err := rt.Stop(); err != nil {
			slog.Debug("stop before reconnect failed", "plugin", pluginID, "err", err)
		}
	}
	if err := rt.Start(ctx, cfg, m.getSecret); err != nil {
		m.mu.Lock()
		m.running[pluginID] = false
		m.mu.Unlock()
		_ = m.rebuildToolIndex()
		return err
	}
	m.mu.Lock()
	m.running[pluginID] = true
	m.mu.Unlock()
	if m.rebuildToolIndex() {
		m.toolsRevision.Add(1)
	}
	return nil
}

func (m *RuntimeManager) HandleAction(ctx context.Context, req *clefpb.PluginActionRequest) (*clefpb.PluginActionResponse, error) {
	if m == nil || req == nil {
		return nil, errors.New("plugin action request is required")
	}
	cleanID := strings.TrimSpace(req.GetPluginId())
	if cleanID == "" {
		return nil, errors.New("plugin_id is required")
	}
	if m.reg != nil {
		_, installed, enabled := m.reg.ConfigSnapshot(cleanID)
		if !installed || !enabled {
			return nil, fmt.Errorf("plugin %q is not active", cleanID)
		}
	}
	m.mu.RLock()
	rt, hasRT := m.runtimes[cleanID]
	m.mu.RUnlock()
	if !hasRT {
		return nil, fmt.Errorf("plugin %q does not support panel actions", cleanID)
	}
	return rt.HandleAction(ctx, req.GetPanelId(), req.GetAction(), req.GetPayloadJson())
}

func (m *RuntimeManager) activeIMRuntime(pluginID string) (IMDeliveryRuntime, error) {
	if m == nil {
		return nil, errors.New("plugin runtime manager is not initialized")
	}
	cleanID := strings.TrimSpace(pluginID)
	if cleanID == "" {
		return nil, errors.New("plugin_id is required")
	}
	m.mu.RLock()
	rt := m.runtimes[cleanID]
	running := m.running[cleanID]
	m.mu.RUnlock()
	if rt == nil || !running {
		return nil, fmt.Errorf("plugin %q is not running", cleanID)
	}
	imRT, ok := rt.(IMDeliveryRuntime)
	if !ok {
		return nil, fmt.Errorf("plugin %q does not implement IM delivery", cleanID)
	}
	return imRT, nil
}

func (m *RuntimeManager) DeliverIMReply(ctx context.Context, pluginID string, target IMDeliveryTarget, text string) (string, error) {
	imRT, err := m.activeIMRuntime(pluginID)
	if err != nil {
		return "", err
	}
	return imRT.DeliverReply(ctx, target, text)
}

func (m *RuntimeManager) DeliverIMApprovalNotice(ctx context.Context, pluginID string, target IMDeliveryTarget, notice IMApprovalNotice) (string, error) {
	imRT, err := m.activeIMRuntime(pluginID)
	if err != nil {
		return "", err
	}
	return imRT.DeliverApprovalNotice(ctx, target, notice)
}

func (m *RuntimeManager) PluginAllowsNonRedlineApproval(pluginID string) bool {
	if m == nil || m.reg == nil {
		return false
	}
	cfg, installed, enabled := m.reg.ConfigSnapshot(strings.TrimSpace(pluginID))
	if !installed || !enabled {
		return false
	}
	return strings.EqualFold(strings.TrimSpace(cfg["allow_non_redline_approval"]), "true")
}

func (m *RuntimeManager) NotifyApprovalToIMPlugins(
	ctx context.Context,
	notice IMApprovalNotice,
	canInteractive bool,
) error {
	if m == nil || m.reg == nil {
		return nil
	}
	m.mu.RLock()
	ids := make([]string, 0, len(m.running))
	for id, isRunning := range m.running {
		if isRunning {
			ids = append(ids, id)
		}
	}
	m.mu.RUnlock()
	slices.Sort(ids)

	var firstErr error
	for _, id := range ids {
		if err := m.notifyOneIMPlugin(ctx, id, notice, canInteractive); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (m *RuntimeManager) notifyOneIMPlugin(
	ctx context.Context,
	pluginID string,
	notice IMApprovalNotice,
	canInteractive bool,
) error {
	cfg, installed, enabled := m.reg.ConfigSnapshot(pluginID)
	chatID := strings.TrimSpace(cfg["default_chat_id"])
	if !installed || !enabled || chatID == "" {
		return nil
	}
	imRT, err := m.activeIMRuntime(pluginID)
	if err != nil {
		return nil
	}
	perPluginNotice := notice
	perPluginNotice.AllowInteractiveDecision = canInteractive && strings.EqualFold(strings.TrimSpace(cfg["allow_non_redline_approval"]), "true")
	_, err = imRT.DeliverApprovalNotice(ctx, IMDeliveryTarget{ChatID: chatID}, perPluginNotice)
	return err
}

func (m *RuntimeManager) Close() error {
	if m == nil {
		return nil
	}
	m.cancel()
	m.mu.Lock()
	toStop := make([]PluginRuntime, 0, len(m.running))
	for id, isRunning := range m.running {
		if isRunning && m.runtimes[id] != nil {
			toStop = append(toStop, m.runtimes[id])
		}
		m.running[id] = false
	}
	m.toolIndex = make(map[string]PluginToolSpec)
	m.mu.Unlock()

	var firstErr error
	for _, rt := range toStop {
		if err := rt.Stop(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (m *RuntimeManager) notifyStateChanged() {
	if m.onChanged != nil {
		m.onChanged()
	}
}
