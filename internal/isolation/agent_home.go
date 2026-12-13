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

// AgentRunSpec describes an ephemeral isolated run configuration that NEVER
// mutates third-party agent home directories (~/.claude, ~/.codex, ~/.gemini, ~/.grok),
// enforcing Stave INV-12.
type AgentRunSpec struct {
	RunID         string
	SolirHome     string
	CLI           string // "claude" | "codex" | "gemini" | "grok"
	MCPServers    map[string]any
	SystemPrompt  string
	ExtraSettings map[string]any
}

// PreparedRun contains the ephemeral files, CLI flags, and env vars for launching
// an external agent CLI without touching any user-global third-party config.
type PreparedRun struct {
	RunDir       string
	SettingsPath string
	MCPPath      string
	CLIArgs      []string
	EnvOverlay   map[string]string
}

// validatedRunSpec is parsed once at PrepareEphemeralRun L0 so L2 helpers trust normalized fields.
type validatedRunSpec struct {
	runID         string
	solirHome     string
	cli           string
	mcpServers    map[string]any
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
		systemPrompt:  strings.TrimSpace(spec.SystemPrompt),
		extraSettings: spec.ExtraSettings,
	}, nil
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
		RunDir:     ephemeralDir,
		EnvOverlay: map[string]string{"SOLIR_EPHEMERAL_RUN_DIR": ephemeralDir},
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
			appendCodexMCPFlags(spec.mcpServers, &out.CLIArgs)
		}
	case "agy", "gemini", "grok", "qwen":
		if out.MCPPath != "" {
			out.EnvOverlay["SOLIR_MCP_CONFIG"] = out.MCPPath
		}
	}
}

func appendCodexMCPFlags(servers map[string]any, cliArgs *[]string) {
	names := make([]string, 0, len(servers))
	for name := range servers {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		cfg, ok := servers[name].(map[string]any)
		if !ok {
			continue
		}
		cmd, _ := cfg["command"].(string)
		if strings.TrimSpace(cmd) == "" {
			continue
		}
		safeName := strings.ReplaceAll(strings.TrimSpace(name), "-", "_")
		cmdLit, _ := json.Marshal(cmd)
		*cliArgs = append(*cliArgs, "-c", fmt.Sprintf("mcp_servers.%s.command=%s", safeName, string(cmdLit)))
		if args, ok := cfg["args"].([]string); ok {
			argsLit, _ := json.Marshal(args)
			*cliArgs = append(*cliArgs, "-c", fmt.Sprintf("mcp_servers.%s.args=%s", safeName, string(argsLit)))
		}
		if envVars := codexMCPEnvVars(name, cfg); len(envVars) > 0 {
			envLit, _ := json.Marshal(envVars)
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
