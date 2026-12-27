package isolation

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

const (
	defaultPiOutputTokens  = 16384
	defaultDshOutputTokens = 256000
)

// MaaSModelSpec describes a single model entry compiled into a CLI's isolated MaaS profile.
type MaaSModelSpec struct {
	ID              string
	PiAPI           string
	ContextWindow   int
	MaxOutputTokens int
	Reasoning       bool
	Vision          bool
}

type MaaSBindingSpec struct {
	SandboxRoot   string
	RunDir        string
	CLI           string
	Mode          string
	ProviderID    string
	ProviderName  string
	RootURL       string
	V1URL         string
	APIKey        string
	SelectedModel string
	Models        []MaaSModelSpec
}

// CLIMaaSBinding contains isolated directories, flags, and env mutations for launching a CLI.
type CLIMaaSBinding struct {
	HomeDir    string
	ConfigPath string
	CLIArgs    []string
	EnvOverlay map[string]string
	EnvUnset   []string
	PiProvider string
	Mode       string
	ProviderID string
}

func (s MaaSBindingSpec) RuntimeModel(requested string) string {
	if s.CLI == "dsh" && s.Mode == "maas" {
		return s.SelectedModel
	}
	return requested
}

func PrepareCLIMaaSBinding(spec MaaSBindingSpec) (*CLIMaaSBinding, error) {
	cli := strings.ToLower(strings.TrimSpace(spec.CLI))
	mode := strings.ToLower(strings.TrimSpace(spec.Mode))
	if mode != "maas" {
		return prepareNativeBinding(cli), nil
	}
	if strings.TrimSpace(spec.SandboxRoot) == "" {
		return nil, fmt.Errorf("sandboxRoot is required for maas mode")
	}
	if strings.TrimSpace(spec.RootURL) == "" || strings.TrimSpace(spec.V1URL) == "" {
		return nil, fmt.Errorf("provider rootUrl and v1Url are required for maas mode")
	}

	safeProvider := sanitizePathSegment(spec.ProviderID)
	homeDir := filepath.Join(spec.SandboxRoot, "maas-homes", safeProvider, cli)
	if err := os.MkdirAll(homeDir, 0o700); err != nil {
		return nil, fmt.Errorf("create maas home dir: %w", err)
	}

	switch cli {
	case "codex":
		return prepareCodexMaaS(homeDir, spec)
	case "claude":
		return prepareClaudeMaaS(homeDir, spec)
	case "pi":
		return preparePiMaaS(homeDir, spec)
	case "dsh":
		return prepareDshMaaS(homeDir, spec)
	default:
		return nil, fmt.Errorf("unsupported MaaS target CLI: %s", spec.CLI)
	}
}

func prepareNativeBinding(cli string) *CLIMaaSBinding {
	b := &CLIMaaSBinding{
		Mode:       "native",
		EnvOverlay: map[string]string{},
	}
	switch cli {
	case "codex":
		b.EnvUnset = []string{"CODEX_HOME", "OPENAI_BASE_URL", "OPENAI_API_KEY", "SOLIR_MAAS_API_KEY"}
	case "claude":
		b.EnvUnset = []string{"CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_MODEL"}
	case "pi":
		b.EnvUnset = []string{"PI_CODING_AGENT_DIR", "SOLIR_MAAS_API_KEY"}
	case "dsh":
		b.EnvUnset = []string{"DSH_HOME", "DEEPSEEK_BASE_URL", "DEEPSEEK_API_KEY", "SOLIR_MAAS_API_KEY"}
	}
	return b
}

func prepareCodexMaaS(homeDir string, spec MaaSBindingSpec) (*CLIMaaSBinding, error) {
	model := pickSelectedModel(spec.SelectedModel, spec.Models)
	var sb strings.Builder
	sb.WriteString("# Solir managed isolated Codex config (INV-12)\n")
	sb.WriteString("model_provider = \"solir_maas\"\n")
	if model != "" {
		sb.WriteString("model = " + strconv.Quote(model) + "\n")
	}
	sb.WriteString("\n[model_providers.solir_maas]\n")
	sb.WriteString("name = \"Solir MaaS\"\n")
	sb.WriteString("base_url = " + strconv.Quote(spec.V1URL) + "\n")
	sb.WriteString("env_key = \"SOLIR_MAAS_API_KEY\"\n")
	sb.WriteString("wire_api = \"responses\"\n")

	cfgPath := filepath.Join(homeDir, "config.toml")
	if err := os.WriteFile(cfgPath, []byte(sb.String()), 0o600); err != nil {
		return nil, err
	}
	return &CLIMaaSBinding{
		HomeDir:    homeDir,
		ConfigPath: cfgPath,
		Mode:       "maas",
		ProviderID: spec.ProviderID,
		EnvOverlay: map[string]string{
			"CODEX_HOME":         homeDir,
			"SOLIR_MAAS_API_KEY": spec.APIKey,
		},
		EnvUnset: []string{"OPENAI_API_KEY", "OPENAI_BASE_URL"},
	}, nil
}

func prepareClaudeMaaS(homeDir string, spec MaaSBindingSpec) (*CLIMaaSBinding, error) {
	model := pickSelectedModel(spec.SelectedModel, spec.Models)
	envSection := map[string]string{
		"ANTHROPIC_BASE_URL": spec.RootURL,
	}
	payload := map[string]any{
		"env": envSection,
	}
	if model != "" {
		envSection["ANTHROPIC_MODEL"] = model
		payload["model"] = model
	}

	cfgPath := filepath.Join(homeDir, "maas-settings.json")
	if err := writeJSONFile(cfgPath, payload); err != nil {
		return nil, err
	}

	overlay := map[string]string{
		"CLAUDE_CONFIG_DIR":    homeDir,
		"ANTHROPIC_BASE_URL":   spec.RootURL,
		"ANTHROPIC_AUTH_TOKEN": spec.APIKey,
		"ANTHROPIC_API_KEY":    spec.APIKey,
	}
	if model != "" {
		overlay["ANTHROPIC_MODEL"] = model
	}
	return &CLIMaaSBinding{
		HomeDir:    homeDir,
		ConfigPath: cfgPath,
		CLIArgs:    []string{"--settings", cfgPath},
		EnvOverlay: overlay,
		Mode:       "maas",
		ProviderID: spec.ProviderID,
	}, nil
}

func preparePiMaaS(homeDir string, spec MaaSBindingSpec) (*CLIMaaSBinding, error) {
	piModels := make([]map[string]any, 0, len(spec.Models))
	for _, m := range spec.Models {
		if strings.TrimSpace(m.ID) == "" {
			continue
		}
		piModels = append(piModels, buildPiModelEntry(m, spec))
	}
	payload := map[string]any{
		"providers": map[string]any{
			"solir-maas": map[string]any{
				"baseUrl":    spec.V1URL,
				"apiKey":     "$SOLIR_MAAS_API_KEY",
				"api":        "openai-completions",
				"authHeader": true,
				"models":     piModels,
			},
		},
	}

	cfgPath := filepath.Join(homeDir, "models.json")
	if err := writeJSONFile(cfgPath, payload); err != nil {
		return nil, err
	}
	return &CLIMaaSBinding{
		HomeDir:    homeDir,
		ConfigPath: cfgPath,
		PiProvider: "solir-maas",
		Mode:       "maas",
		ProviderID: spec.ProviderID,
		EnvOverlay: map[string]string{
			"PI_CODING_AGENT_DIR": homeDir,
			"SOLIR_MAAS_API_KEY":  spec.APIKey,
		},
	}, nil
}

func buildPiModelEntry(m MaaSModelSpec, spec MaaSBindingSpec) map[string]any {
	api := strings.TrimSpace(m.PiAPI)
	if api == "" {
		api = "openai-completions"
	}
	baseURL := spec.V1URL
	if api == "anthropic-messages" {
		baseURL = spec.RootURL
	}
	input := []string{"text"}
	if m.Vision {
		input = append(input, "image")
	}
	ctxWindow := m.ContextWindow
	if ctxWindow <= 0 {
		ctxWindow = 128000
	}
	maxTok := m.MaxOutputTokens
	if maxTok <= 0 {
		maxTok = defaultPiOutputTokens
	}
	return map[string]any{
		"id":            m.ID,
		"name":          m.ID,
		"api":           api,
		"baseUrl":       baseURL,
		"reasoning":     m.Reasoning,
		"input":         input,
		"contextWindow": ctxWindow,
		"maxTokens":     maxTok,
		"cost": map[string]float64{
			"input":      0,
			"output":     0,
			"cacheRead":  0,
			"cacheWrite": 0,
		},
	}
}

func prepareDshMaaS(homeDir string, spec MaaSBindingSpec) (*CLIMaaSBinding, error) {
	model := pickSelectedModel(spec.SelectedModel, spec.Models)
	if model == "" || model == "auto" {
		return nil, fmt.Errorf("select a DeepSeek Harness model for this provider")
	}
	dshModels := buildDshModelList(spec.Models)
	if !slices.ContainsFunc(dshModels, func(m MaaSModelSpec) bool { return m.ID == model }) {
		return nil, fmt.Errorf("model is not assigned to DeepSeek Harness")
	}
	patchBytes := renderDshPatchYAML(spec.RootURL, model, dshModels)

	if !filepath.IsAbs(spec.RunDir) {
		return nil, fmt.Errorf("a private run directory is required for DeepSeek Harness")
	}
	cfgPath := filepath.Join(spec.RunDir, "maas-patch.yml")
	if err := os.WriteFile(cfgPath, patchBytes, 0o600); err != nil {
		return nil, err
	}
	return &CLIMaaSBinding{
		HomeDir:    homeDir,
		ConfigPath: cfgPath,
		CLIArgs:    []string{"--patch", cfgPath},
		Mode:       "maas",
		ProviderID: spec.ProviderID,
		EnvOverlay: map[string]string{
			"DSH_HOME":           homeDir,
			"SOLIR_MAAS_API_KEY": spec.APIKey,
			"DEEPSEEK_BASE_URL":  spec.RootURL,
		},
		EnvUnset: []string{"DEEPSEEK_API_KEY"},
	}, nil
}

func buildDshModelList(models []MaaSModelSpec) []MaaSModelSpec {
	var out []MaaSModelSpec
	seen := map[string]struct{}{}
	for _, m := range models {
		id := strings.TrimSpace(m.ID)
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		m.ID = id
		out = append(out, m)
	}
	return out
}

func renderDshPatchYAML(rootURL, defaultModel string, models []MaaSModelSpec) []byte {
	var sb strings.Builder
	sb.WriteString("# Solir managed isolated DeepSeek Harness patch (INV-12)\n")
	sb.WriteString("- id: llm-deepseek\n")
	sb.WriteString("  config:\n")
	sb.WriteString("    baseURL: " + quoteYAML(rootURL) + "\n")
	sb.WriteString("    apiKeyEnv: \"SOLIR_MAAS_API_KEY\"\n")
	sb.WriteString("    models:\n")
	for _, m := range models {
		ctxWin := m.ContextWindow
		if ctxWin <= 0 {
			ctxWin = 1048576
		}
		maxTok := m.MaxOutputTokens
		if maxTok <= 0 {
			maxTok = defaultDshOutputTokens
		}
		sb.WriteString("      - id: " + quoteYAML(m.ID) + "\n")
		sb.WriteString("        name: " + quoteYAML(m.ID) + "\n")
		sb.WriteString("        contextWindow: " + strconv.Itoa(ctxWin) + "\n")
		sb.WriteString("        maxTokens: " + strconv.Itoa(maxTok) + "\n")
		if m.Vision {
			sb.WriteString("        inputModalities: [\"text\", \"image\"]\n")
		} else {
			sb.WriteString("        inputModalities: [\"text\"]\n")
		}
	}
	for _, id := range []string{"agent-default-model", "acp"} {
		sb.WriteString("- id: " + id + "\n")
		sb.WriteString("  config:\n")
		sb.WriteString("    provider: \"deepseek-official\"\n")
		sb.WriteString("    model: " + quoteYAML(defaultModel) + "\n")
	}
	sb.WriteString("- id: llm-deepseek-account\n")
	sb.WriteString("  disabled: true\n")
	return []byte(sb.String())
}

func quoteYAML(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func pickSelectedModel(selected string, models []MaaSModelSpec) string {
	if s := strings.TrimSpace(selected); s != "" {
		return s
	}
	for _, m := range models {
		if id := strings.TrimSpace(m.ID); id != "" {
			return id
		}
	}
	return ""
}

func sanitizePathSegment(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "default"
	}
	var sb strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			sb.WriteRune(r)
		} else {
			sb.WriteByte('-')
		}
	}
	out := strings.Trim(sb.String(), "-")
	if out == "" {
		return "default"
	}
	return out
}
