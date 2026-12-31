package clef

import (
	"cmp"
	"context"
	"maps"
	"slices"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

type catalogProbe func(context.Context, string, string) tools.RuntimeModelCatalog

func (g *Gateway) buildBootstrapCLIs(toolList []tools.ToolEntry) []*clefpb.CliRuntimeInfo {
	return g.bootstrapWithProbe(toolList, tools.CatalogForCLIWithBinary)
}

func (g *Gateway) bootstrapWithProbe(toolList []tools.ToolEntry, probe catalogProbe) []*clefpb.CliRuntimeInfo {
	orderedIDs := []string{"claude", "codex", "gemini", "pi", "dsh", "agy", "qwen", "opencode", "grok"}
	return g.runtimeCatalog(toolList, orderedIDs, probe)
}

func (g *Gateway) runtimeCLIs(scoped bool) []*clefpb.CliRuntimeInfo {
	entries, _ := g.snapshotBootstrapTools()
	if scoped {
		return g.runtimeCatalog(entries, adapters.PermissionRuntimes(), tools.CatalogForCLIWithBinary)
	}
	return g.buildBootstrapCLIs(entries)
}

func (g *Gateway) runtimeCatalog(toolList []tools.ToolEntry, orderedIDs []string, probe catalogProbe) []*clefpb.CliRuntimeInfo {
	byID := make(map[string]tools.ToolEntry, len(toolList))
	for _, t := range toolList {
		byID[t.ID] = t
	}
	g.stateMu.RLock()
	routed := g.maasRouting["codex"].Mode == "maas"
	g.stateMu.RUnlock()
	catalogs := make(map[string]tools.RuntimeModelCatalog, len(orderedIDs))
	for _, id := range orderedIDs {
		catalogs[id] = probe.resolve(id, byID[id], routed)
	}
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()

	out := make([]*clefpb.CliRuntimeInfo, 0, len(orderedIDs))
	for _, id := range orderedIDs {
		entry := byID[id]
		cat := catalogs[id]
		if id == "codex" && g.maasRouting[id].Mode == "maas" {
			cat = tools.CatalogForCLI(id)
		}
		pb := &clefpb.CliRuntimeInfo{
			Id:                   id,
			Name:                 cmp.Or(entry.Name, id),
			Cmd:                  id,
			Capabilities:         projection.AgentCapabilities(g.adapters.Capabilities(id)),
			Path:                 entry.BinaryPath,
			Ver:                  entry.Version,
			DefaultModel:         cat.DefaultModel,
			Models:               append([]string(nil), cat.Models...),
			DefaultEffort:        cat.DefaultEffort,
			EffortLevels:         append([]string(nil), cat.EffortLevels...),
			ModelEffortLevels:    toEffortListMap(cat.ModelEffortLevels),
			DefaultContextWindow: cat.DefaultContextWindow,
			ModelContextWindows:  maps.Clone(cat.ModelContextWindows),
			Mode:                 "native",
			SupportsMaas:         maas.IsTargetCLI(id),
			Enabled:              true,
			Found:                entry.Installed,
		}
		if pb.Found && pb.Capabilities.PromptPrediction == clefpb.CapabilityMode_CAPABILITY_MODE_NATIVE && predictionSupport(entry) == adapters.PredictionOff {
			pb.Capabilities.PromptPrediction = clefpb.CapabilityMode_CAPABILITY_MODE_UNAVAILABLE
		}
		g.applyMaasToCLI(pb, id)
		if id == "codex" && pb.Mode == "native" && pb.DefaultModel == "auto" {
			pb.DefaultEffort = ""
			delete(pb.ModelEffortLevels, "auto")
		}
		out = append(out, pb)
	}
	return out
}

func (probe catalogProbe) resolve(id string, entry tools.ToolEntry, codexRouted bool) tools.RuntimeModelCatalog {
	if id == "codex" && codexRouted {
		return tools.CatalogForCLI(id)
	}
	if model := magpieModel(id); model != "" {
		return tools.RuntimeModelCatalog{Models: []string{model}, DefaultModel: model}
	}
	if (id == "agy" || id == "codex") && entry.Installed && entry.BinaryPath != "" {
		ctx, cancel := catalogProbeBudget.bind(context.Background())
		defer cancel()
		return probe(ctx, id, entry.BinaryPath)
	}
	return tools.CatalogForCLI(id)
}

func (g *Gateway) applyMaasToCLI(pb *clefpb.CliRuntimeInfo, cliID string) {
	cfg := g.maasRouting[cliID]
	if cfg.Mode != "maas" {
		return
	}
	prov := g.maasProviders[cfg.ProviderID]
	if cliID == "dsh" {
		applyDSHCatalog(pb, prov, cfg)
		return
	}
	if prov == nil || !prov.Enabled {
		return
	}
	pb.Mode = "maas"
	pb.ProviderId = prov.ID
	pb.ProviderName = prov.Name
	assigned := prov.CLIAssignments[cliID]
	if len(assigned) > 0 {
		pb.Models = append([]string(nil), assigned...)
		pb.DefaultModel = assigned[0]
	}
	if cfg.DefaultModel != "" && slices.Contains(pb.Models, cfg.DefaultModel) {
		pb.DefaultModel = cfg.DefaultModel
	}
	if pb.ModelContextWindows == nil {
		pb.ModelContextWindows = make(map[string]int64, len(prov.Models))
	}
	for _, m := range prov.Models {
		if m.ContextWindow > 0 {
			pb.ModelContextWindows[m.ID] = int64(m.ContextWindow)
		}
	}
	if w := pb.ModelContextWindows[pb.DefaultModel]; w > 0 {
		pb.DefaultContextWindow = w
	}
}

func applyDSHCatalog(pb *clefpb.CliRuntimeInfo, prov *maas.MaasProvider, cfg maas.CLIRoutingConfig) {
	pb.Mode, pb.ProviderId = cfg.Mode, cfg.ProviderID
	pb.Models, pb.DefaultModel, pb.ProviderName = nil, "", ""
	pb.ModelContextWindows, pb.DefaultContextWindow, pb.Enabled = nil, 0, false
	if prov == nil || !prov.Enabled {
		return
	}
	choices, selected := dshRoutedModels(prov, cfg.DefaultModel)
	pb.DefaultModel, pb.ProviderName, pb.Enabled = selected, prov.Name, len(choices) > 0
	pb.ModelContextWindows = make(map[string]int64, len(choices))
	for _, model := range choices {
		pb.Models = append(pb.Models, model.ID)
		if model.ContextWindow > 0 {
			pb.ModelContextWindows[model.ID] = int64(model.ContextWindow)
		}
	}
	pb.DefaultContextWindow = pb.ModelContextWindows[selected]
}

func dshRoutedModels(prov *maas.MaasProvider, preferred string) ([]maas.MaasModel, string) {
	catalog := make(map[string]maas.MaasModel, len(prov.Models))
	for _, model := range prov.Models {
		if model.ID != "" && model.ID != "auto" {
			catalog[model.ID] = model
		}
	}
	var choices []maas.MaasModel
	var selected string
	for _, id := range prov.CLIAssignments["dsh"] {
		model, ok := catalog[id]
		if !ok {
			continue
		}
		if selected == "" || id == preferred {
			selected = id
		}
		choices = append(choices, model)
		delete(catalog, id)
	}
	return choices, selected
}

func buildBootstrapSkills(userHome string, grant sandbox.DiscoveryGrant) []*clefpb.SkillInfo {
	if !grant.AllowsPathScan() || userHome == "" {
		return nil
	}
	skills := localenv.ScanSkills(userHome, grant)
	out := make([]*clefpb.SkillInfo, 0, len(skills))
	for _, sk := range skills {
		out = append(out, &clefpb.SkillInfo{
			Id:             sk.ID,
			Name:           sk.Name,
			ShortCode:      sk.Short,
			Dirs:           sk.Dirs,
			Source:         sk.Source,
			Installed:      sk.Installed,
			Enabled:        sk.Enabled,
			CliSync:        sk.CLISync,
			Trigger:        sk.Trigger,
			Rules:          sk.Rules,
			BoundEmployees: sk.BoundEmployees,
			Desc:           sk.Desc,
		})
	}
	return out
}

func buildBootstrapMCPs(userHome string, grant sandbox.DiscoveryGrant) []*clefpb.McpServerInfo {
	if !grant.Valid() || userHome == "" {
		return nil
	}
	mcps := localenv.ScanMCPServers(userHome, grant)
	out := make([]*clefpb.McpServerInfo, 0, len(mcps))
	for _, m := range mcps {
		out = append(out, &clefpb.McpServerInfo{
			Id:         m.ID,
			Name:       m.Name,
			SourceType: m.SourceType,
			Command:    m.Command,
			Args:       m.Args,
			Url:        m.URL,
			Enabled:    m.Enabled,
			Source:     m.Source,
		})
	}
	return out
}
