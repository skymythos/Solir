package clef

import (
	"context"
	"errors"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"google.golang.org/protobuf/proto"
)

func (g *Gateway) restoreCoordinationPolicies(policies map[string]orchestration.Override) error {
	for project, policy := range policies {
		if project != "" && !isSingleSafeSegment(project) {
			return errors.New("invalid coordination policy scope")
		}
		if err := policy.Validate(project, validThreadPreference); err != nil {
			return err
		}
		g.ledger.Policies[project] = policy
	}
	return nil
}

func validThreadPreference(p *clefpb.ThreadPreference) bool {
	return adapters.SupportsRunPermission(p.ToolId) && p.Model != "" && validSelection(p.Model) && validSelection(p.Effort)
}

func (g *Gateway) inheritedLimits(s *orchestration.Ledger, project string) orchestration.Limits {
	defaults := orchestration.Defaults(g.maxThreadsPerWave, g.maxCoordWaves)
	if project == "" {
		return defaults
	}
	return defaults.With(s.Policies[""].Limits)
}

func (g *Gateway) limitsFor(s *orchestration.Ledger, project string) orchestration.Limits {
	return g.inheritedLimits(s, project).With(s.Policies[project].Limits)
}

func (g *Gateway) coordinationLimitsFor(project string) orchestration.Limits {
	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()
	return g.limitsFor(&g.ledger, project)
}

func changedCoordinationPolicy() error {
	return &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_ABORTED, Reason: "COORDINATION_REVISION_CHANGED", Detail: "Coordination settings changed. Refresh and confirm again."}
}

func (g *Gateway) coordinationProject(id string) (string, error) {
	if id == "" {
		return "", nil
	}
	if !isSingleSafeSegment(id) {
		return "", errors.New("invalid project scope")
	}
	p, remote := g.isRemoteProject(id)
	if p == nil || remote || p.GetArchived() || p.GetSshHostId() != "" || !localReviewEnv(p.GetExecutionEnv()) {
		return "", errors.New("coordination requires an active local project")
	}
	return p.GetMainSessionId(), nil
}

func (g *Gateway) allowThreadPreference(p *clefpb.ThreadPreference) bool {
	return validThreadPreference(p) && g.scrubber.ScrubString(p.Model) == p.Model && g.scrubber.ScrubString(p.Effort) == p.Effort
}

func (g *Gateway) opCoordinationSettings(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "coordination settings require a local connection"); err != nil {
		return nil, err
	}
	var in clefpb.CoordinationSettingsRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	parent, err := g.coordinationProject(in.ProjectId)
	if err != nil {
		return nil, err
	}
	change, err := orchestration.ParseSettingsChange(&in, g.allowThreadPreference)
	if err != nil {
		return nil, err
	}
	if change == nil {
		return g.coordinationSettings(in.ProjectId, parent), nil
	}
	g.launchMu.Lock()
	defer g.launchMu.Unlock()
	err = g.commitCoordination(func(s *orchestration.Ledger) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !change.Apply(s) {
			return changedCoordinationPolicy()
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return g.coordinationSettings(in.ProjectId, parent), nil
}

func (g *Gateway) coordinationSettings(project, parent string) *clefpb.CoordinationSettingsResponse {
	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()
	return g.ledger.Settings(project, parent, g.inheritedLimits(&g.ledger, project))
}
