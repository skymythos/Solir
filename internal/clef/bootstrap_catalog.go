package clef

import (
	"context"
	"maps"
	"slices"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func (g *Gateway) buildBootstrapCLIs(toolList []tools.ToolEntry) []*clefpb.CliRuntimeInfo {
	byID := make(map[string]tools.ToolEntry, len(toolList))
	for _, t := range toolList {
		byID[t.ID] = t
	}
	orderedIDs := []string{"claude", "codex", "gemini", "pi", "dsh", "agy", "qwen", "opencode", "grok"}
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()

	out := make([]*clefpb.CliRuntimeInfo, 0, len(orderedIDs))
	for _, id := range orderedIDs {
		entry := byID[id]
		cat := resolveBootstrapCLICatalog(id, entry)
		name := entry.Name
		if name == "" {
			name = id
		}
		pb := &clefpb.CliRuntimeInfo{
			Id:                   id,
			Name:                 name,
			Cmd:                  id,
			Capabilities:         agentCapabilities(g.adapters.Capabilities(id)),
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
		g.applyMaasToCLI(pb, id)
		out = append(out, pb)
	}
	return out
}

func resolveBootstrapCLICatalog(id string, entry tools.ToolEntry) tools.RuntimeModelCatalog {
	if model := magpieModel(id); model != "" {
		return tools.RuntimeModelCatalog{Models: []string{model}, DefaultModel: model}
	}
	if id == "agy" && entry.Installed && entry.BinaryPath != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		return tools.CatalogForCLIWithBinary(ctx, id, entry.BinaryPath)
	}
	return tools.CatalogForCLI(id)
}

func (g *Gateway) applyMaasToCLI(pb *clefpb.CliRuntimeInfo, cliID string) {
	cfg, ok := g.maasRouting[cliID]
	if !ok || cfg.Mode != "maas" {
		return
	}
	prov := g.maasProviders[cfg.ProviderID]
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
