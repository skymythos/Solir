package clef

import (
	"context"
	"strings"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func (g *Gateway) registerMaasHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_MAAS_SET_DECISION_POLICY] = g.opMaasDecisionPolicy
	g.handlers[clefpb.ClefOp_CLEF_OP_MAAS_UPSERT_PROVIDER] = g.opMaasUpsertProvider
	g.handlers[clefpb.ClefOp_CLEF_OP_MAAS_SYNC_PROVIDER] = g.opMaasSyncProvider
	g.handlers[clefpb.ClefOp_CLEF_OP_MAAS_UPDATE_ASSIGNMENTS] = g.opMaasUpdateAssignments
	g.handlers[clefpb.ClefOp_CLEF_OP_MAAS_SET_PROVIDER_ENABLED] = g.opMaasSetProviderEnabled
	g.handlers[clefpb.ClefOp_CLEF_OP_MAAS_DELETE_PROVIDER] = g.opMaasDeleteProvider
	g.handlers[clefpb.ClefOp_CLEF_OP_MAAS_SET_CLI_ROUTING] = g.opMaasSetCliRouting
}

func (g *Gateway) maasStatePB() *clefpb.MaasState {
	return g.maasSnapshot(true)
}

func (g *Gateway) maasSnapshot(local bool) *clefpb.MaasState {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	out := g.maasProviders.Proto(g.maasRouting, g.secrets.ProviderKey, local)
	if local {
		g.fillDecisionSnapshotLocked(out)
	}
	return out
}

func (g *Gateway) opMaasUpsertProvider(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.UpsertMaasProviderRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	id, err := g.upsertProviderRecord(&in)
	if err != nil {
		return nil, err
	}
	if in.AutoSync {
		if err := g.syncProviderModels(ctx, id, false); err != nil {
			return nil, err
		}
	}
	if err := g.writePersistedState(); err != nil {
		return nil, err
	}
	g.refreshScrubberSecrets()
	return g.maasStatePB(), nil
}

func (g *Gateway) upsertProviderRecord(in *clefpb.UpsertMaasProviderRequest) (string, error) {
	g.decisions.commit.Lock()
	defer g.decisions.commit.Unlock()
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	id, invalidate, err := g.maasProviders.Upsert(in)
	if invalidate {
		g.decisions.invalidateProviderLocked(id)
	}
	return id, err
}

func (g *Gateway) syncProviderModels(ctx context.Context, id string, reset bool) error {
	g.stateMu.RLock()
	discovery, err := g.maasProviders.Discovery(id)
	g.stateMu.RUnlock()
	if discovery == nil {
		return err
	}
	discovery.Fetch(ctx, g.proxy.HTTPClient(), g.resolveMaasAPIKey(id))
	g.stateMu.Lock()
	discovery.Apply(g.maasProviders, reset)
	g.stateMu.Unlock()
	return nil
}

func (g *Gateway) opMaasSyncProvider(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SyncMaasProviderRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if err := g.syncProviderModels(ctx, strings.TrimSpace(in.ProviderId), in.ResetAssignments); err != nil {
		return nil, err
	}
	g.savePersistedState()
	return g.maasStatePB(), nil
}

func (g *Gateway) editMaasProvider(id string, apply func(*models.Provider) error) (proto.Message, error) {
	g.decisions.commit.Lock()
	defer g.decisions.commit.Unlock()
	g.stateMu.Lock()
	if p := g.maasProviders[id]; p != nil {
		if err := apply(p); err != nil {
			g.stateMu.Unlock()
			return nil, err
		}
		if !p.Enabled {
			g.decisions.invalidateProviderLocked(id)
		}
	}
	g.stateMu.Unlock()
	if err := g.writePersistedState(); err != nil {
		return nil, err
	}
	return g.maasStatePB(), nil
}

func (g *Gateway) opMaasUpdateAssignments(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.UpdateMaasAssignmentsRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	return g.editMaasProvider(in.ProviderId, func(p *models.Provider) error {
		return models.ApplyAssignments(p, &in)
	})
}

func (g *Gateway) opMaasSetProviderEnabled(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetMaasProviderEnabledRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	return g.editMaasProvider(in.ProviderId, func(p *models.Provider) error {
		p.Enabled = in.Enabled
		return nil
	})
}

func (g *Gateway) opMaasDeleteProvider(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.DeleteMaasProviderRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid := strings.TrimSpace(in.GetProviderId())
	g.decisions.commit.Lock()
	defer g.decisions.commit.Unlock()
	g.stateMu.Lock()
	g.decisions.invalidateProviderLocked(pid)
	delete(g.maasProviders, pid)
	g.maasRouting.RemoveProvider(pid)
	g.stateMu.Unlock()
	g.secrets.Apply(nil, []string{MaasSecretKey(pid)})
	if err := g.writePersistedState(); err != nil {
		return nil, err
	}
	g.refreshScrubberSecrets()
	return g.maasStatePB(), nil
}

func (g *Gateway) opMaasSetCliRouting(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetMaasCliRoutingRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	g.stateMu.Lock()
	err := g.maasRouting.Configure(g.maasProviders, &in)
	g.stateMu.Unlock()
	if err != nil {
		return nil, err
	}
	g.savePersistedState()
	return g.maasStatePB(), nil
}
