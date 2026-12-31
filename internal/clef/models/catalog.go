package models

import (
	"cmp"
	"maps"
	"slices"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func (routing Routing) Runtime(id string, entry tools.ToolEntry, cat tools.RuntimeModelCatalog, capabilities *clefpb.AgentCapabilities) *clefpb.CliRuntimeInfo {
	if id == "codex" && routing[id].Mode == "maas" {
		cat = tools.CatalogForCLI(id)
	}
	return &clefpb.CliRuntimeInfo{
		Id:                   id,
		Name:                 cmp.Or(entry.Name, id),
		Cmd:                  id,
		Capabilities:         capabilities,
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
}

func (routing Routing) Apply(providers Providers, pb *clefpb.CliRuntimeInfo, cliID string) {
	routing.applyProvider(providers, pb, cliID)
	if cliID == "codex" && pb.Mode == "native" && pb.DefaultModel == "auto" {
		pb.DefaultEffort = ""
		delete(pb.ModelEffortLevels, "auto")
	}
}

func (routing Routing) applyProvider(providers Providers, pb *clefpb.CliRuntimeInfo, cliID string) {
	cfg := routing[cliID]
	if cfg.Mode != "maas" {
		return
	}
	prov := providers.Chat(cfg.ProviderID)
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
	choices, selected := DSHRoutedModels(prov, cfg.DefaultModel)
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

func DSHRoutedModels(prov *maas.MaasProvider, preferred string) ([]maas.MaasModel, string) {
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
