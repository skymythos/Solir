package clef

import (
	"errors"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func gateQuestion(projectID, gateID, title, prompt string) *clefpb.DecisionGate {
	gid := strings.TrimSpace(gateID)
	return &clefpb.DecisionGate{
		ProjectId: strings.TrimSpace(projectID), Id: gid,
		Title: fallbackStr(title, gid), Prompt: strings.TrimSpace(prompt),
	}
}

func gateAnswer(projectID, gateID string, approved bool, resolvedBy string) *clefpb.DecisionGate {
	return &clefpb.DecisionGate{
		ProjectId: strings.TrimSpace(projectID), Id: strings.TrimSpace(gateID),
		Resolved: true, Approved: approved, ResolvedBy: fallbackStr(resolvedBy, "local_host"),
	}
}

func (p *persistedGatewayState) setDAG(next *clefpb.DagSnapshot) {
	index, found := slices.BinarySearchFunc(p.ProjectDAGs, next.ProjectId, func(dag *clefpb.DagSnapshot, id string) int {
		return strings.Compare(dag.ProjectId, id)
	})
	if found {
		p.ProjectDAGs[index] = next
		return
	}
	p.ProjectDAGs = slices.Insert(p.ProjectDAGs, index, next)
}

func (g *Gateway) commitGate(request *clefpb.DecisionGate) (*clefpb.DecisionGate, error) {
	g.persistMu.Lock()
	defer g.persistMu.Unlock()
	payload := g.snapshotPersistPayload()
	changed := false
	gate, snap, err := g.orch.RegisterGate(request, func(next *clefpb.DagSnapshot) error {
		payload.setDAG(next)
		changed = true
		return g.writePersistedPayloadLocked(payload)
	})
	if errors.Is(err, orchestration.ErrGateConflict) {
		return nil, &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_ABORTED, Reason: "DECISION_GATE_CONFLICT", I18NKey: "err.conflict", Detail: "Decision gate changed. Refresh the project."}
	}
	if errors.Is(err, orchestration.ErrGateMissing) {
		return nil, &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_NOT_FOUND, Reason: "DECISION_GATE_NOT_FOUND", Detail: "Unknown decision gate"}
	}
	if err != nil {
		return nil, err
	}
	if changed {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DAG_UPDATED, "", snap)
	}
	return gate, nil
}
