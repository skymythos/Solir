package plugins

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/mcp"
)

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

func (m *RuntimeManager) InvokeTool(ctx context.Context, call PluginToolCall) (mcp.ToolResult, string, error) {
	if m == nil {
		return mcp.ToolResult{}, "", errors.New("plugin runtime manager is not initialized")
	}
	spec, ok := m.LookupTool(call.ToolName)
	if !ok {
		return mcp.ToolResult{}, "", fmt.Errorf("unknown or disabled plugin tool %q", call.ToolName)
	}
	m.mu.RLock()
	rt := m.runtimes[spec.PluginID]
	running := m.running[spec.PluginID]
	m.mu.RUnlock()
	if rt == nil || !running {
		return mcp.ToolResult{}, "", fmt.Errorf("plugin %q runtime is not active", spec.PluginID)
	}
	res, err := rt.InvokeTool(ctx, call)
	return res, spec.RiskTier, err
}
