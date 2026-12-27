package clef

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas"
)

const (
	maskedKeyEdge      = 4
	minMaskedKeyLength = 2 * maskedKeyEdge
)

func (g *Gateway) registerMaasHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_MAAS_UPSERT_PROVIDER] = g.opMaasUpsertProvider
	g.handlers[clefpb.ClefOp_CLEF_OP_MAAS_SYNC_PROVIDER] = g.opMaasSyncProvider
	g.handlers[clefpb.ClefOp_CLEF_OP_MAAS_UPDATE_ASSIGNMENTS] = g.opMaasUpdateAssignments
	g.handlers[clefpb.ClefOp_CLEF_OP_MAAS_SET_PROVIDER_ENABLED] = g.opMaasSetProviderEnabled
	g.handlers[clefpb.ClefOp_CLEF_OP_MAAS_DELETE_PROVIDER] = g.opMaasDeleteProvider
	g.handlers[clefpb.ClefOp_CLEF_OP_MAAS_SET_CLI_ROUTING] = g.opMaasSetCliRouting
}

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

func fromEffortListMap(src map[string]*clefpb.EffortList) map[string][]string {
	out := make(map[string][]string, len(src))
	for k, v := range src {
		if v != nil {
			out[k] = append([]string(nil), v.GetLevels()...)
		}
	}
	return out
}

func (g *Gateway) maasStatePB() *clefpb.MaasState {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	pbProvs := make([]*clefpb.MaasProvider, 0, len(g.maasProviders))
	for id, provider := range g.maasProviders {
		if provider == nil {
			continue
		}
		pbProvs = append(pbProvs, convertMaasProviderPB(provider, g.resolveMaasAPIKey(id)))
	}
	sort.Slice(pbProvs, func(i, j int) bool { return pbProvs[i].GetId() < pbProvs[j].GetId() })
	routing := make(map[string]*clefpb.MaasCliRouting, len(g.maasRouting))
	for cli, cfg := range g.maasRouting {
		provName := ""
		if pr := g.maasProviders[cfg.ProviderID]; pr != nil {
			provName = pr.Name
		}
		routing[cli] = &clefpb.MaasCliRouting{
			Cli: cli, Mode: cfg.Mode, ProviderId: cfg.ProviderID,
			ProviderName: provName, DefaultModel: cfg.DefaultModel,
		}
	}
	return &clefpb.MaasState{Providers: pbProvs, CliRouting: routing}
}

func convertMaasProviderPB(p *maas.MaasProvider, runtimeKey string) *clefpb.MaasProvider {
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
	return &clefpb.MaasProvider{
		Id: p.ID, Name: p.Name, BaseUrl: p.BaseURL, ApiKeyPreview: maskAPIKeyPreview(runtimeKey),
		HasApiKey: runtimeKey != "", ConnectorType: p.ConnectorType, GatewayKind: p.GatewayKind,
		Enabled: p.Enabled, Models: models, CliAssignments: toEffortListMap(p.CLIAssignments),
		ModelProtocols: p.ModelProtocols, LastSyncedAt: syncedAt, LastError: p.LastSyncError,
	}
}

func (g *Gateway) opMaasUpsertProvider(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.UpsertMaasProviderRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	rootURL, v1URL, err := maas.NormalizeBaseURL(in.GetBaseUrl())
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	id := strings.TrimSpace(in.GetId())
	if id == "" {
		id = fmt.Sprintf("maas-%d", now.UnixNano())
	}
	g.upsertProviderRecord(&in, id, rootURL, v1URL, now)
	if in.GetAutoSync() {
		g.syncProviderModels(ctx, id, false)
	}
	g.savePersistedState()
	g.refreshScrubberSecrets()
	return g.maasStatePB(), nil
}

func (g *Gateway) upsertProviderRecord(in *clefpb.UpsertMaasProviderRequest, id, rootURL, v1URL string, now time.Time) {
	name := fallbackStr(in.GetName(), fallbackStr(in.GetConnectorType(), "Custom MaaS"))
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	existing := g.maasProviders[id]
	if existing == nil {
		existing = &maas.MaasProvider{ID: id, Enabled: true, CreatedAt: now, CLIAssignments: map[string][]string{}}
	}
	existing.Name = name
	existing.BaseURL = strings.TrimSpace(in.GetBaseUrl())
	existing.RootURL = rootURL
	existing.V1URL = v1URL
	existing.ConnectorType = fallbackStr(in.GetConnectorType(), "generic")
	existing.GatewayKind = fallbackStr(in.GetGatewayKind(), "auto")
	existing.Enabled = in.GetEnabled() || existing.CreatedAt.Equal(now)
	existing.UpdatedAt = now
	existing.MaskedAPIKey = ""
	g.maasProviders[id] = existing
}

func (g *Gateway) syncProviderModels(ctx context.Context, id string, reset bool) {
	g.stateMu.RLock()
	prov := g.maasProviders[id]
	g.stateMu.RUnlock()
	if prov == nil {
		return
	}
	client := g.proxy.HTTPClient()
	if client == nil {
		g.recordMaasSyncError(prov, "network proxy unavailable")
		return
	}
	key := g.resolveMaasAPIKey(id)
	detected, models, err := maas.FetchModels(ctx, client, prov.BaseURL, key, prov.GatewayKind)
	now := time.Now().UTC()
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	if err != nil {
		prov.LastSyncError = err.Error()
		return
	}
	prov.DetectedKind = detected
	prov.Models = models
	prov.LastSyncedAt = &now
	prov.LastSyncError = ""
	prov.CLIAssignments = maas.SanitizeAssignments(
		maas.BuildAutoAssignments(detected, models, prov.CLIAssignments, !reset),
		models,
	)
}

func (g *Gateway) recordMaasSyncError(prov *maas.MaasProvider, msg string) {
	g.stateMu.Lock()
	prov.LastSyncError = msg
	g.stateMu.Unlock()
}

func (g *Gateway) opMaasSyncProvider(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SyncMaasProviderRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	g.syncProviderModels(ctx, strings.TrimSpace(in.GetProviderId()), in.GetResetAssignments())
	g.savePersistedState()
	return g.maasStatePB(), nil
}

func (g *Gateway) editMaasProvider(id string, apply func(*maas.MaasProvider)) (proto.Message, error) {
	g.stateMu.Lock()
	if prov := g.maasProviders[id]; prov != nil {
		apply(prov)
	}
	g.stateMu.Unlock()
	g.savePersistedState()
	return g.maasStatePB(), nil
}

func (g *Gateway) opMaasUpdateAssignments(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.UpdateMaasAssignmentsRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	return g.editMaasProvider(in.GetProviderId(), func(prov *maas.MaasProvider) {
		prov.CLIAssignments = maas.SanitizeAssignments(fromEffortListMap(in.GetCliAssignments()), prov.Models)
		if len(in.GetModelProtocols()) > 0 {
			prov.ModelProtocols = in.GetModelProtocols()
		}
	})
}

func (g *Gateway) opMaasSetProviderEnabled(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetMaasProviderEnabledRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	return g.editMaasProvider(in.GetProviderId(), func(prov *maas.MaasProvider) {
		prov.Enabled = in.GetEnabled()
	})
}

func (g *Gateway) opMaasDeleteProvider(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.DeleteMaasProviderRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid := strings.TrimSpace(in.GetProviderId())
	g.stateMu.Lock()
	delete(g.maasProviders, pid)
	for cli, cfg := range g.maasRouting {
		if cfg.ProviderID == pid {
			g.maasRouting[cli] = maas.CLIRoutingConfig{Mode: "native"}
		}
	}
	g.stateMu.Unlock()
	g.secrets.Apply(nil, []string{MaasSecretKey(pid)})
	g.savePersistedState()
	g.refreshScrubberSecrets()
	return g.maasStatePB(), nil
}

func (g *Gateway) opMaasSetCliRouting(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetMaasCliRoutingRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	cli := strings.ToLower(strings.TrimSpace(in.GetCli()))
	mode := fallbackStr(in.GetMode(), "native")
	g.stateMu.Lock()
	g.maasRouting[cli] = maas.CLIRoutingConfig{
		Mode:         mode,
		ProviderID:   strings.TrimSpace(in.GetProviderId()),
		DefaultModel: strings.TrimSpace(in.GetDefaultModel()),
	}
	g.stateMu.Unlock()
	g.savePersistedState()
	return g.maasStatePB(), nil
}
