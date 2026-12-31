package models

import (
	"maps"
	"sort"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const (
	maskedKeyEdge      = 4
	minMaskedKeyLength = 2 * maskedKeyEdge
)

func maskAPIKeyPreview(key string) string {
	trimmed := strings.TrimSpace(key)
	if trimmed == "" {
		return ""
	}
	runes := []rune(trimmed)
	if len(runes) <= minMaskedKeyLength {
		return "****"
	}
	return string(runes[:maskedKeyEdge]) + "****" + string(runes[len(runes)-maskedKeyEdge:])
}

func toEffortListMap(src map[string][]string) map[string]*clefpb.EffortList {
	out := make(map[string]*clefpb.EffortList, len(src))
	for k, v := range src {
		out[k] = &clefpb.EffortList{Levels: append([]string(nil), v...)}
	}
	return out
}

func (providers Providers) Proto(routes Routing, key func(string) string, local bool) *clefpb.MaasState {
	pbProvs := make([]*clefpb.MaasProvider, 0, len(providers))
	for id, provider := range providers {
		if provider == nil || (!local && DecisionOnly(provider)) {
			continue
		}
		pbProvs = append(pbProvs, convertMaasProviderPB(provider, key(id)))
	}
	sort.Slice(pbProvs, func(i, j int) bool { return pbProvs[i].GetId() < pbProvs[j].GetId() })
	routing := make(map[string]*clefpb.MaasCliRouting, len(routes))
	for cli, cfg := range routes {
		provName := ""
		if pr := providers[cfg.ProviderID]; pr != nil {
			provName = pr.Name
		}
		routing[cli] = &clefpb.MaasCliRouting{
			Cli: cli, Mode: cfg.Mode, ProviderId: cfg.ProviderID,
			ProviderName: provName, DefaultModel: cfg.DefaultModel,
		}
	}

	return &clefpb.MaasState{Providers: pbProvs, CliRouting: routing}
}

func convertMaasProviderPB(p *Provider, runtimeKey string) *clefpb.MaasProvider {
	models := make([]*clefpb.MaasModel, 0, len(p.Models))
	for _, m := range p.Models {
		models = append(models, &clefpb.MaasModel{
			Id: m.ID, Name: m.ID, Family: m.OwnedBy,
			ContextWindow: int64(m.ContextWindow), Protocols: append([]string(nil), m.Protocols...),
		})
	}
	syncedAt := ""
	if p.LastSyncedAt != nil {
		syncedAt = p.LastSyncedAt.UTC().Format(time.RFC3339)
	}
	preview := ""
	if !DecisionOnly(p) {
		preview = maskAPIKeyPreview(runtimeKey)
	}
	return &clefpb.MaasProvider{
		Id: p.ID, Name: p.Name, BaseUrl: p.BaseURL, ApiKeyPreview: preview,
		HasApiKey: runtimeKey != "", ConnectorType: p.ConnectorType, GatewayKind: p.GatewayKind,
		Enabled: p.Enabled, Models: models, CliAssignments: toEffortListMap(p.CLIAssignments),
		ModelProtocols: maps.Clone(p.ModelProtocols), LastSyncedAt: syncedAt, LastError: p.LastSyncError,
	}
}
