package clef

import (
	"context"

	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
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
		pb := g.maasRouting.Runtime(id, entry, catalogs[id], projection.AgentCapabilities(g.adapters.Capabilities(id)))
		if pb.Found && pb.Capabilities.PromptPrediction == clefpb.CapabilityMode_CAPABILITY_MODE_NATIVE && predictionSupport(entry) == adapters.PredictionOff {
			pb.Capabilities.PromptPrediction = clefpb.CapabilityMode_CAPABILITY_MODE_UNAVAILABLE
		}
		g.applyMaasToCLI(pb, id)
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
	g.maasRouting.Apply(g.maasProviders, pb, cliID)
}

func buildBootstrapSkills(userHome string, grant sandbox.DiscoveryGrant) []*clefpb.SkillInfo {
	return models.Skills(userHome, grant)
}

func buildBootstrapMCPs(userHome string, grant sandbox.DiscoveryGrant) []*clefpb.McpServerInfo {
	return models.MCPs(userHome, grant)
}
