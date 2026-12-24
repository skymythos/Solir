package isolation

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestPrepareCLIMaaSBinding_ZeroIntrusionAndSecrets(t *testing.T) {
	tmpRoot := t.TempDir()
	fakeUserHome := filepath.Join(tmpRoot, "user-home")
	sandboxRoot := filepath.Join(tmpRoot, "sandbox-root")

	for _, dir := range []string{".codex", ".claude", ".pi", ".dsh"} {
		full := filepath.Join(fakeUserHome, dir)
		if err := os.MkdirAll(full, 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", full, err)
		}
		if err := os.Chmod(full, 0o555); err != nil {
			t.Fatalf("chmod %s: %v", full, err)
		}
		t.Cleanup(func() { _ = os.Chmod(full, 0o755) })
	}

	const secretKey = "sk-super-secret-maas-token-999"
	models := []MaaSModelSpec{
		{ID: "gpt-5.4", PiAPI: "openai-responses", ContextWindow: 400000, MaxOutputTokens: 128000, Reasoning: true, Vision: true},
		{ID: "claude-sonnet-4-6", PiAPI: "anthropic-messages", ContextWindow: 200000, MaxOutputTokens: 64000, Reasoning: true},
		{ID: "deepseek-v4-pro", PiAPI: "anthropic-messages", ContextWindow: 1048576, MaxOutputTokens: 256000, Reasoning: true, Vision: true},
	}

	for _, cli := range []string{"codex", "claude", "pi", "dsh"} {
		b, err := PrepareCLIMaaSBinding(MaaSBindingSpec{
			SandboxRoot:   sandboxRoot,
			RunDir:        t.TempDir(),
			CLI:           cli,
			Mode:          "maas",
			ProviderID:    "prov-apigo",
			ProviderName:  "APIGO",
			RootURL:       "https://maas.apigo.ai",
			V1URL:         "https://maas.apigo.ai/v1",
			APIKey:        secretKey,
			SelectedModel: models[0].ID,
			Models:        models,
		})
		if err != nil {
			t.Fatalf("PrepareCLIMaaSBinding(%s) failed: %v", cli, err)
		}
		if !strings.HasPrefix(b.HomeDir, filepath.Join(sandboxRoot, "maas-homes")) {
			t.Fatalf("cli %s home %s escaped sandboxRoot %s", cli, b.HomeDir, sandboxRoot)
		}
		raw, rErr := os.ReadFile(b.ConfigPath)
		if rErr != nil {
			t.Fatalf("read config %s: %v", b.ConfigPath, rErr)
		}
		text := string(raw)
		if strings.Contains(text, secretKey) {
			t.Fatalf("secret leaked into disk config for %s (%s)", cli, b.ConfigPath)
		}
		if strings.Contains(strings.ToLower(text), "skybot") {
			t.Fatalf("legacy skybot branding found in %s config:\n%s", cli, text)
		}

		switch cli {
		case "codex":
			if !strings.Contains(text, `wire_api = "responses"`) || !strings.Contains(text, `base_url = "https://maas.apigo.ai/v1"`) || !strings.Contains(text, `model_provider = "solir_maas"`) {
				t.Fatalf("unexpected codex config.toml:\n%s", text)
			}
			if b.EnvOverlay["CODEX_HOME"] != b.HomeDir || b.EnvOverlay["SOLIR_MAAS_API_KEY"] != secretKey {
				t.Fatalf("unexpected codex env overlay: %+v", b.EnvOverlay)
			}
			if !slices.Contains(b.EnvUnset, "OPENAI_API_KEY") || !slices.Contains(b.EnvUnset, "OPENAI_BASE_URL") {
				t.Fatalf("unexpected codex EnvUnset: %v", b.EnvUnset)
			}
		case "claude":
			if !slices.Equal(b.CLIArgs, []string{"--settings", b.ConfigPath}) {
				t.Fatalf("unexpected claude args: %v", b.CLIArgs)
			}
			if b.EnvOverlay["ANTHROPIC_BASE_URL"] != "https://maas.apigo.ai" || b.EnvOverlay["ANTHROPIC_AUTH_TOKEN"] != secretKey {
				t.Fatalf("unexpected claude env overlay: %+v", b.EnvOverlay)
			}
		case "pi":
			var parsed struct {
				Providers map[string]struct {
					APIKey  string `json:"apiKey"`
					BaseURL string `json:"baseUrl"`
					Models  []struct {
						ID      string `json:"id"`
						API     string `json:"api"`
						BaseURL string `json:"baseUrl"`
					} `json:"models"`
				} `json:"providers"`
			}
			if uErr := json.Unmarshal(raw, &parsed); uErr != nil {
				t.Fatalf("unmarshal pi models.json: %v", uErr)
			}
			prov, ok := parsed.Providers["solir-maas"]
			if !ok || prov.APIKey != "$SOLIR_MAAS_API_KEY" || len(prov.Models) != 3 {
				t.Fatalf("unexpected pi models.json: %s", text)
			}
			if prov.Models[1].API != "anthropic-messages" || prov.Models[1].BaseURL != "https://maas.apigo.ai" {
				t.Fatalf("unexpected pi claude model entry: %+v", prov.Models[1])
			}
		case "dsh":
			if !slices.Equal(b.CLIArgs, []string{"--patch", b.ConfigPath}) {
				t.Fatalf("unexpected dsh args: %v", b.CLIArgs)
			}
			if !strings.Contains(text, `baseURL: "https://maas.apigo.ai"`) || !strings.Contains(text, `apiKeyEnv: "SOLIR_MAAS_API_KEY"`) {
				t.Fatalf("unexpected dsh patch yaml:\n%s", text)
			}
			if !slices.Contains(b.EnvUnset, "DEEPSEEK_API_KEY") {
				t.Fatalf("unexpected dsh EnvUnset: %v", b.EnvUnset)
			}
		}
	}

	nat, err := PrepareCLIMaaSBinding(MaaSBindingSpec{CLI: "codex", Mode: "native"})
	if err != nil {
		t.Fatalf("native binding failed: %v", err)
	}
	if !slices.Contains(nat.EnvUnset, "CODEX_HOME") || !slices.Contains(nat.EnvUnset, "OPENAI_BASE_URL") || !slices.Contains(nat.EnvUnset, "SOLIR_MAAS_API_KEY") {
		t.Fatalf("native codex EnvUnset missing expected keys: %v", nat.EnvUnset)
	}
}
