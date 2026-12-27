package isolation

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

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
	TypedMCPServers []mcpwire.Server
}

type validatedRunSpec struct {
	runID         string
	solirHome     string
	cli           string
	mcpServers    map[string]any
	typedMCP      []mcpwire.Server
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
		typedMCP:      mcpwire.Parse(spec.MCPServers),
		systemPrompt:  strings.TrimSpace(spec.SystemPrompt),
		extraSettings: spec.ExtraSettings,
	}, nil
}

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
			mcpwire.AppendCodexFlags(spec.typedMCP, &out.CLIArgs)
		}
	case "agy", "gemini", "grok", "qwen", "opencode", "pi", "dsh":
		if out.MCPPath != "" {
			out.EnvOverlay["SOLIR_MCP_CONFIG"] = out.MCPPath
		}
	}
}

func writeJSONFile(path string, v any) error {
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, raw, 0o600)
}
