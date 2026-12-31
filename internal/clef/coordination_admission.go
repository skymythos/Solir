package clef

import (
	"errors"
	"fmt"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) reserveThreadBatch(parent *clefpb.Session, req *clefpb.SendPromptRequest, run string, items []*clefpb.SubagentActivity) error {
	slots := make([]orchestration.Slot, 0, len(items))
	for _, item := range items {
		p := item.Proposal
		slots = append(slots, orchestration.Slot{Key: item.Id, ThreadID: p.TargetSessionId, Revision: p.TargetRevision, Write: p.UseWorktree})
	}
	return g.commitCoordinationBatch(orchestration.StartProposals(run, items), func(s *orchestration.Ledger) error {
		limits, err := g.confirmationLimits(s, parent.ProjectId, req.CoordinationRevision)
		if err != nil {
			return err
		}
		if len(slots) > min(limits.Suggestions, limits.Starts) || s.ActiveWaves[run] != nil {
			return errors.New("too many assignments for one confirmation")
		}
		if err := s.CheckCapacity(parent.ProjectId, slots, limits.Concurrency); err != nil {
			return err
		}
		w, err := g.newWave(parent.ProjectId, parent.Id, run, orchestration.WakePolicyAllDone, limits)
		if err != nil {
			return err
		}
		if err := g.checkProposedRevisions(slots); err != nil {
			return err
		}
		if req.ExpectedRevision != "" && req.ExpectedRevision != g.sessionSnapshot(parent.Id).GetRevision() {
			return historyChanged()
		}
		if w.Epoch != g.coordinationEpoch(parent) || w.Scope != g.coordinationScope(parent) {
			return errors.New("coordinator changed before confirmation")
		}
		w.Slots, w.Approved, w.Starts, w.ParentRunID = slots, true, len(slots), run
		w.ParentRevision = parent.Revision
		s.ActiveWaves[run] = w
		return nil
	})
}

func (g *Gateway) newWave(project, parent, id, policy string, limits orchestration.Limits) (*orchestration.Wave, error) {
	current, err := g.activeSession(parent)
	if err != nil {
		return nil, err
	}
	if current.ProjectId != project || !g.dispatchCoordinator(current) || current.GetGoal().GetStatus() == goalActive {
		return nil, errors.New("coordination requires an available local project coordinator without an active goal")
	}
	return &orchestration.Wave{
		ProjectID: project, ParentSessionID: parent, WaveID: id, WakePolicy: orchestration.NormalizeWakePolicy(policy),
		Epoch: g.coordinationEpoch(current), Scope: g.coordinationScope(current), Limits: limits, UpdatedAt: time.Now().UTC().Format(time.RFC3339Nano),
	}, nil
}

func (g *Gateway) reserveThread(project, parent string, p orchestration.Assignment, approved *clefpb.SubagentActivity) (orchestration.Reservation, error) {
	r := orchestration.Reservation{Project: project, Parent: parent, Wave: p.WaveID, Key: approved.GetId()}
	if approved != nil {
		g.asyncMu.Lock()
		defer g.asyncMu.Unlock()
		w, slot := g.ledger.Slot(r)
		if w == nil || slot == nil || !w.Approved || slot.RunID != "" || slot.ThreadID != p.ThreadID || slot.Write != p.UseWorktree {
			return r, errors.New("approved reservation changed")
		}
		return r, nil
	}
	r.Key = g.orch.NextID("slot")
	err := g.commitCoordination(func(s *orchestration.Ledger) error {
		if p.ParentRunID != "" && s.Manual(project) {
			return changedCoordinationPolicy()
		}
		limits := g.limitsFor(s, project)
		slots := []orchestration.Slot{{Key: r.Key, ThreadID: p.ThreadID, Write: p.UseWorktree}}
		if err := s.CheckCapacity(project, slots, limits.Concurrency); err != nil {
			return err
		}
		w, err := g.dispatchWave(s, &r, p, limits)
		if err != nil {
			return err
		}
		return w.ReserveDirect(slots[0], limits)
	})
	return r, err
}

func (g *Gateway) dispatchWave(s *orchestration.Ledger, r *orchestration.Reservation, p orchestration.Assignment, limits orchestration.Limits) (*orchestration.Wave, error) {
	if p.Wait {
		r.Wave = g.orch.NextID("sync")
	}
	if r.Wave == "" {
		if w := s.CompatibleWave(r.Parent, p.WakePolicy); w != nil {
			r.Wave = w.WaveID
		}
	}
	if r.Wave == "" {
		r.Wave = g.orch.NextID("wave")
	}
	if w := s.ActiveWaves[r.Wave]; w != nil {
		if !w.OpenFor(r.Parent, p.WakePolicy) || w.ProjectID != r.Project || w.ParentRunID != p.ParentRunID {
			return nil, fmt.Errorf("wave %q is closed or wake_policy is locked to %q", r.Wave, w.WakePolicy)
		}
		if err := g.currentCoordinator(r.Project, r.Parent, w.Epoch, w.Scope); err != nil {
			return nil, err
		}
		return w, nil
	}
	w, err := g.newWave(r.Project, r.Parent, r.Wave, p.WakePolicy, limits)
	if err != nil {
		return nil, err
	}
	w.ParentRunID = p.ParentRunID
	if err := g.applyCoordinationGrant(w); err != nil {
		return nil, err
	}
	w.Synchronous = p.Wait
	w.WaveDepth = s.Depths[r.Parent] + 1
	s.ActiveWaves[r.Wave] = w
	return w, nil
}

func (g *Gateway) bindReservation(r orchestration.Reservation, child *clefpb.Session, run string) error {
	return g.commitCoordination(func(s *orchestration.Ledger) error {
		w, slot := s.Slot(r)
		if slot == nil || slot.RunID != "" || !canBind(r, child, run) {
			return errors.New("thread reservation is no longer available")
		}
		if slot.ThreadID != child.Id && (slot.ThreadID != "" || s.HasTarget(child.Id)) {
			return errors.New("assignment target changed before start")
		}
		if err := g.currentCoordinator(r.Project, r.Parent, w.Epoch, w.Scope); err != nil {
			return err
		}
		if slot.Revision != "" && slot.Revision != g.proposalRevision(g.sessionSnapshot(child.Id)) {
			return errors.New("suggested thread changed before start")
		}
		slot.ThreadID, slot.RunID, slot.Scope = child.Id, run, g.coordinationScope(child)
		return nil
	})
}

func (g *Gateway) checkProposedRevisions(slots []orchestration.Slot) error {
	for _, slot := range slots {
		if slot.ThreadID != "" && (slot.Revision == "" || slot.Revision != g.proposalRevision(g.sessionSnapshot(slot.ThreadID))) {
			return errors.New("suggested thread changed before confirmation")
		}
	}
	return nil
}

func canBind(r orchestration.Reservation, child *clefpb.Session, run string) bool {
	return child.GetId() != "" && run != "" && child.ProjectId == r.Project && child.GetGoal().GetStatus() != goalActive
}

func (g *Gateway) repairLimit(w orchestration.Wake) int {
	return min(w.RepairLimit, g.coordinationLimitsFor(w.ProjectID).Repairs)
}

func (g *Gateway) reserveRepair(v *verificationRun, thread, run string) error {
	w := v.wave
	source := w.Source(thread)
	if source == "" || run == "" || run == source {
		return errors.New("repair requires an exact execution source")
	}
	child, err := g.activeSession(thread)
	if err != nil {
		return err
	}
	slot := orchestration.Slot{Key: source, RunID: run, ThreadID: thread, Write: true, Scope: g.coordinationScope(child)}
	if err = g.guardTarget(w.ProjectID, slot); err != nil {
		return err
	}
	var used int
	err = g.commitCoordination(func(s *orchestration.Ledger) error {
		var err error
		used, err = s.ReserveRepair(w, slot, g.runSnapshot(thread), g.limitsFor(s, w.ProjectID))
		return err
	})
	if err == nil {
		v.wave.RepairsUsed = used
	}
	return err
}

func (g *Gateway) guardRepair(v *verificationRun, thread, run string) error {
	w := v.wave
	if err := g.guardWake(w); err != nil {
		return err
	}
	g.asyncMu.Lock()
	current := g.ledger.Wake(w.ParentSessionID, w.ID)
	overLimit := g.ledger.ActiveCount(w.ProjectID) > g.limitsFor(&g.ledger, w.ProjectID).Concurrency
	g.asyncMu.Unlock()
	if overLimit {
		return errors.New("coordination limit reduced before repair")
	}
	if current == nil || !current.Repair.Owns(thread, run) || current.Repair.Key != w.Source(thread) {
		return errors.New("repair reservation changed")
	}
	if current.RepairsUsed != w.RepairsUsed || current.RepairsUsed > g.repairLimit(*current) {
		return orchestration.ErrRepairAllowance
	}
	prior := g.runSnapshot(thread)
	if !completedRun(prior, current.Repair.Key) && (prior.GetRunId() != run || prior.GetStatus() != sessionlog.RunAccepted) {
		return errors.New("repair execution changed")
	}
	return g.guardTarget(w.ProjectID, *current.Repair)
}

func (g *Gateway) completeRepair(v *verificationRun, summary orchestration.Summary, activity *clefpb.SubagentActivity) error {
	w := v.wave
	changes := &orchestration.ActivityChanges{}
	return g.commitCoordinationBatch(changes, func(s *orchestration.Ledger) error {
		source, err := s.CompleteRepair(w, summary)
		if err != nil {
			return err
		}
		return g.orch.StageRepair(changes, w, source, summary, activity)
	})
}
