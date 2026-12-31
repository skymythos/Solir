package clef

import (
	"context"
	"errors"
	"math"
	"sync"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

type decisionRuntime struct {
	commit   sync.Mutex
	settings models.Preferences
	grants   map[string]*repairAuthorization
	models.Executor
}

func (g *Gateway) decisionFor(project, scenario string) models.Request {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	return g.decisions.settings.Request(project, scenario, g.maasProviders, g.secrets.ProviderVersion)
}

func (g *Gateway) decisionCurrent(r models.Request) bool {
	return r.Mode != "" && g.decisionFor(r.Scope, r.Scenario) == r
}

func (d *decisionRuntime) invalidateProviderLocked(id string) {
	next := d.settings.WithoutProvider(id)
	if next.Revision != d.settings.Revision {
		d.grants = nil
	}
	d.settings = next
}

func (g *Gateway) opMaasDecisionPolicy(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "decision settings require a local connection"); err != nil {
		return nil, err
	}
	var in clefpb.SetMaasDecisionPolicyRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.ReadOnly {
		if in.Policy != nil || in.Repair != nil {
			return nil, errors.New("refresh cannot modify decision settings")
		}
		return g.maasStatePB(), nil
	}
	if err := g.saveDecisionPolicy(ctx, conn, &in); err != nil {
		return nil, err
	}
	return g.maasStatePB(), nil
}

func (g *Gateway) saveDecisionPolicy(ctx context.Context, conn *peerConn, in *clefpb.SetMaasDecisionPolicyRequest) error {
	g.decisions.commit.Lock()
	defer g.decisions.commit.Unlock()
	if _, err := g.coordinationProject(in.GetPolicy().GetProjectId()); err != nil {
		return err
	}
	g.stateMu.RLock()
	policy, err := g.maasProviders.Policy(in.Policy, g.secrets.ProviderKey)
	current := g.decisions.settings
	g.stateMu.RUnlock()
	if err != nil {
		return err
	}
	project := in.Policy.ProjectId
	if current.Revision != in.ExpectedRevision || current.Revision == math.MaxUint32 {
		return &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_ABORTED, Reason: "DECISION_REVISION_CHANGED", Detail: "Decision settings changed. Refresh before saving."}
	}
	next := current.With(project, policy)
	grant, err := g.prepareRepairGrant(conn, project, next, in.Repair)
	if err != nil {
		return err
	}
	g.persistMu.Lock()
	defer g.persistMu.Unlock()
	payload := g.snapshotPersistPayload()
	payload.Decisions = next
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := g.writePersistedPayloadLocked(payload); err != nil {
		return err
	}
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	g.decisions.settings = next
	g.decisions.replaceGrant(project, grant)
	return nil
}

func (g *Gateway) fillDecisionSnapshotLocked(out *clefpb.MaasState) {
	d := &g.decisions
	d.settings.Fill(out)
	for project := range d.grants {
		if grant := g.repairGrantLocked(project); grant != nil {
			out.RepairGrants = append(out.RepairGrants, proto.CloneOf(grant.bound))
		}
	}
	out.DecisionStats = d.Snapshot()
}
