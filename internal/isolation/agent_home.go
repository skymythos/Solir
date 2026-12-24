package isolation

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type MCPServerSpec struct {
	Name    string
	Command string
	Args    []string
	Env     map[string]string
	EnvVars []string
}

type AgentRunSpec struct {
	RunID         string
	SolirHome     string
	CLI           string
	MCPServers    map[string]any
	SystemPrompt  string
	ExtraSettings map[string]any
}

type PreparedRun struct {
	RunDir          string
	SettingsPath    string
	MCPPath         string
	CLIArgs         []string
	EnvOverlay      map[string]string
	TypedMCPServers []MCPServerSpec
}

type validatedRunSpec struct {
	runID         string
	solirHome     string
	cli           string
	mcpServers    map[string]any
	typedMCP      []MCPServerSpec
	systemPrompt  string
	extraSettings map[string]any
}

func parseAgentRunSpec(spec AgentRunSpec) (validatedRunSpec, error) {
	runID := strings.TrimSpace(spec.RunID)
	if runID == "" || strings.ContainsAny(runID, `/\..`) {
		return validatedRunSpec{}, fmt.Errorf("invalid runID: %q", spec.RunID)
	}
	solirHome := strings.TrimSpace(spec.SolirHome)
	if solirHome == "" {
		return validatedRunSpec{}, fmt.Errorf("solirHome is required")
	}
	return validatedRunSpec{
		runID:         runID,
		solirHome:     solirHome,
		cli:           strings.ToLower(strings.TrimSpace(spec.CLI)),
		mcpServers:    spec.MCPServers,
		typedMCP:      NormalizeMCPServers(spec.MCPServers),
		systemPrompt:  strings.TrimSpace(spec.SystemPrompt),
		extraSettings: spec.ExtraSettings,
	}, nil
}

func NormalizeMCPServers(raw map[string]any) []MCPServerSpec {
	if len(raw) == 0 {
		return nil
	}
	names := make([]string, 0, len(raw))
	for name := range raw {
		names = append(names, name)
	}
	sort.Strings(names)

	out := make([]MCPServerSpec, 0, len(names))
	for _, name := range names {
		spec, ok := parseSingleMCPServer(name, raw[name])
		if !ok {
			continue
		}
		out = append(out, spec)
	}
	return out
}

func parseSingleMCPServer(name string, rawCfg any) (MCPServerSpec, bool) {
	cleanName := strings.TrimSpace(name)
	cfg, ok := rawCfg.(map[string]any)
	if cleanName == "" || !ok {
		return MCPServerSpec{}, false
	}
	cmd, _ := cfg["command"].(string)
	cleanCmd := strings.TrimSpace(cmd)
	if cleanCmd == "" {
		return MCPServerSpec{}, false
	}
	return MCPServerSpec{
		Name:    cleanName,
		Command: cleanCmd,
		Args:    extractStringSlice(cfg["args"]),
		Env:     extractStringMap(cfg["env"]),
		EnvVars: codexMCPEnvVars(cleanName, cfg),
	}, true
}

func extractStringSlice(raw any) []string {
	switch typed := raw.(type) {
	case []string:
		if len(typed) == 0 {
			return nil
		}
		return append([]string(nil), typed...)
	case []any:
		out := make([]string, 0, len(typed))
		for _, item := range typed {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	default:
		return nil
	}
}

func extractStringMap(raw any) map[string]string {
	switch typed := raw.(type) {
	case map[string]string:
		if len(typed) == 0 {
			return nil
		}
		out := make(map[string]string, len(typed))
		maps.Copy(out, typed)
		return out
	case map[string]any:
		out := make(map[string]string, len(typed))
		for k, v := range typed {
			if s, ok := v.(string); ok {
				out[k] = s
			}
		}
		if len(out) == 0 {
			return nil
		}
		return out
	default:
		return nil
	}
}

// PrepareEphemeralRun writes per-run config solely under <SolirHome>/runs/<RunID>/ephemeral/.
func PrepareEphemeralRun(spec AgentRunSpec) (*PreparedRun, error) {
	parsed, err := parseAgentRunSpec(spec)
	if err != nil {
		return nil, err
	}

	ephemeralDir := filepath.Join(parsed.solirHome, "runs", parsed.runID, "ephemeral")
	if err := os.MkdirAll(ephemeralDir, 0o700); err != nil {
		return nil, fmt.Errorf("create ephemeral dir: %w", err)
	}

	out := &PreparedRun{
		RunDir:          ephemeralDir,
		EnvOverlay:      map[string]string{"SOLIR_EPHEMERAL_RUN_DIR": ephemeralDir},
		TypedMCPServers: parsed.typedMCP,
	}
	if err := writeRunConfigs(ephemeralDir, parsed, out); err != nil {
		return nil, err
	}
	applyCLIBindings(parsed, out)
	return out, nil
}

func writeRunConfigs(ephemeralDir string, spec validatedRunSpec, out *PreparedRun) error {
	if len(spec.mcpServers) > 0 {
		mcpPath := filepath.Join(ephemeralDir, "mcp-config.json")
		if err := writeJSONFile(mcpPath, map[string]any{"mcpServers": spec.mcpServers}); err != nil {
			return err
		}
		out.MCPPath = mcpPath
	}

	if len(spec.extraSettings) == 0 && spec.systemPrompt == "" {
		return nil
	}
	payload := make(map[string]any, len(spec.extraSettings)+1)
	maps.Copy(payload, spec.extraSettings)
	if spec.systemPrompt != "" {
		payload["solirSystemPrompt"] = spec.systemPrompt
	}
	settingsPath := filepath.Join(ephemeralDir, "settings.json")
	if err := writeJSONFile(settingsPath, payload); err != nil {
		return err
	}
	out.SettingsPath = settingsPath
	return nil
}

func applyCLIBindings(spec validatedRunSpec, out *PreparedRun) {
	switch spec.cli {
	case "claude":
		if out.SettingsPath != "" {
			out.CLIArgs = append(out.CLIArgs, "--settings", out.SettingsPath)
		}
		if out.MCPPath != "" {
			out.CLIArgs = append(out.CLIArgs, "--mcp-config", out.MCPPath)
		}
		if spec.systemPrompt != "" {
			out.CLIArgs = append(out.CLIArgs, "--append-system-prompt", spec.systemPrompt)
		}
	case "codex":
		if out.MCPPath != "" {
			out.EnvOverlay["SOLIR_CODEX_MCP_CONFIG"] = out.MCPPath
			appendCodexMCPFlags(spec.typedMCP, &out.CLIArgs)
		}
	case "agy", "gemini", "grok", "qwen", "opencode", "pi", "dsh":
		if out.MCPPath != "" {
			out.EnvOverlay["SOLIR_MCP_CONFIG"] = out.MCPPath
		}
	}
}

func appendCodexMCPFlags(servers []MCPServerSpec, cliArgs *[]string) {
	for _, srv := range servers {
		safeName := strings.ReplaceAll(srv.Name, "-", "_")
		cmdLit, _ := json.Marshal(srv.Command)
		*cliArgs = append(*cliArgs, "-c", fmt.Sprintf("mcp_servers.%s.command=%s", safeName, string(cmdLit)))
		if len(srv.Args) > 0 {
			argsLit, _ := json.Marshal(srv.Args)
			*cliArgs = append(*cliArgs, "-c", fmt.Sprintf("mcp_servers.%s.args=%s", safeName, string(argsLit)))
		}
		if len(srv.EnvVars) > 0 {
			envLit, _ := json.Marshal(srv.EnvVars)
			*cliArgs = append(*cliArgs, "-c", fmt.Sprintf("mcp_servers.%s.env_vars=%s", safeName, string(envLit)))
		}
	}
}

func codexMCPEnvVars(serverName string, cfg map[string]any) []string {
	if explicit, ok := cfg["envVars"].([]string); ok && len(explicit) > 0 {
		return explicit
	}
	switch strings.ToLower(strings.TrimSpace(serverName)) {
	case "solir-coordinator", "solir_coordinator":
		return []string{"SOLIR_COORDINATOR_TOKEN"}
	case "cua-driver", "cua_driver":
		return []string{"CUA_DRIVER_EMBEDDED", "CUA_DRIVER_HOST_BUNDLE_ID"}
	default:
		return nil
	}
}

func writeJSONFile(path string, v any) error {
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, raw, 0o600)
}
