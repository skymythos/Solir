package models

import (
	"cmp"
	"fmt"
	"maps"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/isolation"
)

func ApplyBinding(spec isolation.MaaSBindingSpec, env map[string]string, args *[]string) ([]string, error) {
	if spec.Mode == "maas" && spec.RootURL == "" {
		return nil, fmt.Errorf("provider %s is unavailable, check Settings > Models", spec.ProviderID)
	}
	if spec.Mode == "maas" && strings.TrimSpace(spec.APIKey) == "" {
		return nil, fmt.Errorf("missing API key for %s, configure the provider in Settings > Models", spec.ProviderID)
	}
	binding, err := isolation.PrepareCLIMaaSBinding(spec)
	if err != nil || binding == nil {
		return nil, err
	}
	for _, k := range binding.EnvUnset {
		delete(env, k)
	}
	maps.Copy(env, binding.EnvOverlay)
	*args = append(append([]string(nil), binding.CLIArgs...), *args...)
	return binding.EnvUnset, nil
}

func (routes Routing) Binding(providers Providers, sandboxRoot, cliID, selectedModel string, key func(string) string) isolation.MaaSBindingSpec {
	cfg := routes[cliID]
	if cfg.Mode != "maas" {
		return isolation.MaaSBindingSpec{CLI: cliID, Mode: "native"}
	}
	prov := providers.Chat(cfg.ProviderID)
	if prov == nil || !prov.Enabled {
		if cliID == "dsh" {
			return isolation.MaaSBindingSpec{CLI: cliID, Mode: "maas", ProviderID: cfg.ProviderID}
		}
		return isolation.MaaSBindingSpec{CLI: cliID, Mode: "native"}
	}
	available := prov.Models
	modelID := cmp.Or(strings.TrimSpace(selectedModel), cfg.DefaultModel)
	if cliID == "dsh" {
		available, modelID = DSHRoutedModels(prov, cfg.DefaultModel)
		if selectedModel != "" && !strings.EqualFold(selectedModel, "auto") {
			modelID = selectedModel
		}
	}
	models := make([]isolation.MaaSModelSpec, 0, len(available))
	for _, m := range available {
		models = append(models, isolation.MaaSModelSpec{
			ID: m.ID, ContextWindow: m.ContextWindow, MaxOutputTokens: m.MaxOutputTokens,
			Reasoning: m.Reasoning, Vision: m.Vision,
		})
	}
	return isolation.MaaSBindingSpec{
		SandboxRoot: sandboxRoot, CLI: cliID, Mode: "maas",
		ProviderID: prov.ID, ProviderName: prov.Name,
		RootURL: prov.RootURL, V1URL: prov.V1URL, APIKey: key(prov.ID),
		SelectedModel: modelID, Models: models,
	}
}
