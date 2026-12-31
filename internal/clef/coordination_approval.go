package clef

import (
	"context"
	"errors"
	"fmt"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

type launchGuardKey struct{}

func withLaunchGuard(ctx context.Context, guard func() error) context.Context {
	prior, ok := ctx.Value(launchGuardKey{}).(func() error)
	if !ok {
		return context.WithValue(ctx, launchGuardKey{}, guard)
	}
	return context.WithValue(ctx, launchGuardKey{}, func() error {
		if err := prior(); err != nil {
			return err
		}
		return guard()
	})
}

func (g *Gateway) markAuthorizedDispatch(ctx context.Context, session, run string) error {
	guard, ok := ctx.Value(launchGuardKey{}).(func() error)
	if !ok {
		return g.markDispatch(session, run)
	}
	g.launchMu.Lock()
	defer g.launchMu.Unlock()
	if err := guard(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return g.markDispatch(session, run)
}

func (g *Gateway) coordinationEpoch(s *clefpb.Session) int64 {
	if s.Epoch == 0 && g.cfg.Sessions != nil {
		return g.cfg.Sessions.InitialEpoch()
	}
	return s.Epoch
}

func (g *Gateway) coordinationScope(s *clefpb.Session) string {
	tool := s.ToolId
	if g.isProjectMainChatSession(s) || g.workspaceCoordinator(s) {
		tool, _, _, _ = g.resolveParentDispatchContext(s.ProjectId, s.Id)
	}
	return g.coordinationTargetScope(s, tool, s.AgentProfileId)
}

func (g *Gateway) coordinationTargetScope(s *clefpb.Session, tool, role string) string {
	target := &clefpb.SendPromptRequest{SessionId: s.Id, ToolId: tool, AgentProfileId: new(role)}
	return fmt.Sprintf("%x/%d/%s", g.goalScope(nil, s, target), g.coordinationEpoch(s), s.GetBaselineRevision())
}

func (g *Gateway) currentCoordinator(project, parent string, epoch int64, scope string) error {
	current, err := g.activeSession(parent)
	if err != nil {
		return err
	}
	if current.ProjectId != project || g.coordinationEpoch(current) != epoch || !g.dispatchCoordinator(current) || current.GetGoal().GetStatus() == goalActive || g.coordinationScope(current) != scope {
		return errors.New("coordination destination or permission changed")
	}
	return nil
}

func (g *Gateway) guardTarget(project string, slot orchestration.Slot) error {
	child, err := g.activeSession(slot.ThreadID)
	if err != nil {
		return err
	}
	if child.ProjectId != project || !g.localProjectThread(child) || child.GetGoal().GetStatus() == goalActive || slot.Scope == "" || g.coordinationScope(child) != slot.Scope {
		return errors.New("assignment destination or permission changed")
	}
	if child.WorkspaceId != "" {
		_, err := g.workspaceRootDir(child)
		return err
	}
	if slot.Write && (child.WorktreePath == "" || child.WorktreeMode != "worktree") {
		return errors.New("edit assignment lost its isolated worktree")
	}
	return nil
}

func (g *Gateway) guardDispatch(r orchestration.Reservation, run string, req *clefpb.SendPromptRequest, permission agentRun) error {
	g.asyncMu.Lock()
	w, slot := g.ledger.Slot(r)
	overLimit := !g.ledger.DispatchAllowed(r.Project, w, g.limitsFor(&g.ledger, r.Project))
	g.asyncMu.Unlock()
	if w == nil || overLimit {
		return errors.New("coordination limit reduced before dispatch")
	}
	if slot == nil || !slot.Owns(req.SessionId, run) || slot.Write != (req.WorkspaceMode == "write") {
		return errors.New("assignment reservation no longer matches")
	}
	if err := g.currentCoordinator(r.Project, r.Parent, w.Epoch, w.Scope); err != nil {
		return err
	}
	if err := g.checkWorkspaceAssignment(r.Parent, req.SessionId); err != nil {
		return err
	}
	if err := g.guardTarget(r.Project, *slot); err != nil {
		return err
	}
	if err := g.guardDelegatedPermission(permission, w.ParentRunID, r, req); err != nil {
		return err
	}
	if err := g.guardOrigin(r.Parent, w.ParentRunID); err != nil {
		return err
	}
	if !w.Approved {
		return nil
	}
	return g.guardApprovedAssignment(w, slot, r, req, run)
}

func (g *Gateway) guardApprovedAssignment(w *orchestration.Wave, slot *orchestration.Slot, r orchestration.Reservation, req *clefpb.SendPromptRequest, run string) error {
	item := g.orch.Proposal(r.Key)
	if item.GetProposal() == nil || item.ParentSessionId != r.Parent || item.RunId != w.WaveID || item.Proposal.Epoch != w.Epoch || item.Proposal.UseWorktree != slot.Write || item.ToolId != req.ToolId {
		return errors.New("approved assignment changed")
	}
	if item.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED || item.ChildSessionId != req.SessionId || item.Proposal.ChildRunId != run {
		return errors.New("approved assignment no longer owns the child")
	}
	return nil
}

func (g *Gateway) coordinationBusy(session string) bool {
	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()
	if g.ledger.HasTarget(session) || len(g.ledger.Pending[session]) != 0 {
		return true
	}
	for _, w := range g.ledger.ActiveWaves {
		if w.ParentSessionID == session {
			return true
		}
	}
	return false
}

func (g *Gateway) validateCoordinationOwner(s *clefpb.Session, in *clefpb.SendPromptRequest) error {
	if (dispatchMode(in.WorkspaceMode) || in.WorkspaceMode == startThreadsMode) && s.GetGoal().GetStatus() == goalActive {
		return errors.New("pause the current goal before dispatching work")
	}
	g.asyncMu.Lock()
	reserved := g.ledger.HasTarget(s.Id)
	g.asyncMu.Unlock()
	if reserved {
		return errors.New("finish or inspect the reserved assignment before sending")
	}
	return nil
}

type coordinationGrant struct {
	project, scope string
	limits         orchestration.Limits
}

func (g *Gateway) confirmationLimits(s *orchestration.Ledger, project, revision string) (orchestration.Limits, error) {
	limits := g.limitsFor(s, project)
	if revision == "" {
		return limits.LegacyApproval(), nil
	}
	if revision != s.Revision(project) {
		return orchestration.Limits{}, changedCoordinationPolicy()
	}
	return limits, nil
}

func (g *Gateway) confirmationScope(s *clefpb.Session, req *clefpb.SendPromptRequest) string {
	role := s.AgentProfileId
	if req.AgentProfileId != nil {
		role = *req.AgentProfileId
	}
	return g.coordinationTargetScope(s, req.ToolId, role)
}

func (g *Gateway) coordinatorGrant(parent *clefpb.Session, req *clefpb.SendPromptRequest) (*coordinationGrant, error) {
	if !dispatchMode(req.WorkspaceMode) {
		return nil, nil
	}
	if !g.dispatchCoordinator(parent) {
		return nil, errors.New("coordination requires the local main session")
	}
	g.asyncMu.Lock()
	if g.ledger.Manual(parent.ProjectId) {
		g.asyncMu.Unlock()
		if req.WorkspaceMode == workspaceMode {
			return nil, nil
		}
		return nil, changedCoordinationPolicy()
	}
	limits, err := g.confirmationLimits(&g.ledger, parent.ProjectId, req.CoordinationRevision)
	g.asyncMu.Unlock()
	if err != nil {
		return nil, err
	}
	return &coordinationGrant{project: parent.ProjectId, scope: g.confirmationScope(parent, req), limits: limits}, nil
}

func (g *Gateway) bindCoordinationGrant(ctx context.Context, req *clefpb.SendPromptRequest, grant *coordinationGrant) context.Context {
	if grant == nil {
		return ctx
	}
	g.runStateMu.Lock()
	a := g.sessionActivity[req.SessionId]
	a.coordination = grant
	g.sessionActivity[req.SessionId] = a
	g.runStateMu.Unlock()
	return withLaunchGuard(ctx, func() error {
		parent, err := g.activeSession(req.SessionId)
		if err != nil {
			return err
		}
		if !g.dispatchCoordinator(parent) || parent.ProjectId != grant.project || parent.GetGoal().GetStatus() == goalActive || g.confirmationScope(parent, req) != grant.scope {
			return errors.New("coordinator changed before dispatch")
		}
		return nil
	})
}

func (g *Gateway) applyCoordinationGrant(w *orchestration.Wave) error {
	g.runStateMu.RLock()
	active := g.sessionActivity[w.ParentSessionID]
	g.runStateMu.RUnlock()
	if w.ParentRunID != "" && (w.ParentRunID != active.runID || active.status != sessionlog.RunRunning) {
		return errors.New("coordinator stopped before reservation")
	}
	grant := active.coordination
	if grant == nil || active.runID != w.WaveID {
		return nil
	}
	if grant.project != w.ProjectID || grant.scope != w.Scope || active.status != sessionlog.RunRunning {
		return errors.New("coordinator changed before reservation")
	}
	w.Limits.Waves = min(w.Limits.Waves, grant.limits.Waves)
	w.Limits.Concurrency = min(w.Limits.Concurrency, grant.limits.Concurrency)
	w.Limits.Repairs = min(w.Limits.Repairs, grant.limits.Repairs)
	return nil
}

func (g *Gateway) guardOrigin(parent, run string) error {
	if run == "" {
		return nil
	}
	g.runStateMu.RLock()
	active := g.sessionActivity[parent]
	g.runStateMu.RUnlock()
	if active.runID == run {
		if active.status == sessionlog.RunRunning || active.status == runFinishing && active.finishingOK {
			return nil
		}
	} else if g.executionReceipt(parent, run) == sessionlog.RunDone {
		return nil
	}
	return errors.New("coordinator stopped or lost its execution receipt")
}

func (g *Gateway) guardDelegatedPermission(permission agentRun, parentRun string, r orchestration.Reservation, req *clefpb.SendPromptRequest) error {
	if permission.repair != nil {
		if err := g.currentRepair(permission.repair, false); err != nil {
			return err
		}
	}
	if permission.parentRun != "" && (permission.parentRun != parentRun || permission.parent != r.Parent || permission.project != r.Project) {
		return errors.New("child permission belongs to a different coordinator")
	}
	if err := g.checkRunPermission(permission, req.SessionId); err != nil {
		return err
	}
	if permission.parentRun == "" && g.permissionFor(permission.peer, req).mode != permission.mode {
		return errors.New("child permission changed")
	}
	return nil
}
