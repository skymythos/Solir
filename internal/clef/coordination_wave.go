package clef

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"

	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) recordSessionArtifact(sessionID, relPath string) {
	sid := strings.TrimSpace(sessionID)
	p := strings.TrimSpace(relPath)
	if sid == "" || p == "" {
		return
	}
	g.runStateMu.Lock()
	defer g.runStateMu.Unlock()
	activity := g.sessionActivity[sid]
	if slices.Contains(activity.artifacts, p) {
		return
	}
	activity.artifacts = append(activity.artifacts, p)
	g.sessionActivity[sid] = activity
}

func (g *Gateway) recordSessionMemoryUpdate(sessionID string) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return
	}
	g.runStateMu.Lock()
	activity := g.sessionActivity[sid]
	activity.memoryUpdated = true
	g.sessionActivity[sid] = activity
	g.runStateMu.Unlock()
}

func (g *Gateway) snapshotSessionKnowledgeActivity(sessionID string) ([]string, bool) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return nil, false
	}
	g.runStateMu.RLock()
	activity := g.sessionActivity[sid]
	arts := slices.Clone(activity.artifacts)
	memUpdated := activity.memoryUpdated
	g.runStateMu.RUnlock()
	return arts, memUpdated
}

func (g *Gateway) dispatchRun(parent string) string {
	if mode, _ := g.turnModes.Load(parent); mode != "coordinate" && mode != workspaceMode && mode != proposeMode {
		return ""
	}
	g.runStateMu.RLock()
	defer g.runStateMu.RUnlock()
	return g.sessionActivity[parent].runID
}

func (g *Gateway) selectedWorkspaceWave(parent *clefpb.Session, w orchestration.Wake) bool {
	if !g.workspaceCoordinator(parent) || w.ParentRunID == "" || w.ParentSessionID != parent.Id {
		return false
	}
	for _, summary := range w.Summaries {
		child := g.sessionSnapshot(summary.ThreadID)
		if child.GetWorkspaceId() != workspaceOwnerID(parent) || child.GetParentSessionId() != parent.Id {
			return false
		}
	}
	return len(w.Summaries) > 0
}

func (g *Gateway) reviewedWaveTargets(parent *clefpb.Session, w orchestration.Wake) (map[string]bool, error) {
	targets, err := g.orch.ProposalTargets(parent.Id, w.WaveID)
	if err != nil {
		return nil, err
	}
	if len(targets) == 0 && !w.Approved {
		if g.selectedWorkspaceWave(parent, w) {
			return nil, nil
		}
		return w.DirectReviewTargets(), nil
	}
	if len(targets) == 0 {
		return nil, errors.New("approved thread destination changed")
	}
	if err := g.checkReviewedWave(parent, w); err != nil {
		return nil, err
	}
	return targets, nil
}

func (g *Gateway) checkReviewedWave(parent *clefpb.Session, w orchestration.Wake) error {
	current := g.sessionSnapshot(w.ParentSessionID)
	if current == nil || !g.localCoordinator(current) || current.Id != parent.Id || current.ProjectId != w.ProjectID || current.ToolId != parent.ToolId {
		return errors.New("approved thread destination changed")
	}
	event, err := g.reviewedRunEvent(current.Id, w.WaveID, startThreadsMode, current.ToolId)
	if err != nil || event.Epoch != current.Epoch {
		return errors.New("approved thread history changed")
	}
	return nil
}

func (g *Gateway) waveVerification(parent *clefpb.Session, w orchestration.Wake) (*verificationRun, error) {
	targets, err := g.reviewedWaveTargets(parent, w)
	if err != nil {
		return nil, err
	}
	if len(targets) == 0 {
		return nil, nil
	}
	if len(targets) != len(w.Summaries) {
		return nil, errors.New("incomplete thread results")
	}
	edits, reports, err := g.partitionWaveReports(w, targets)
	if err != nil || len(edits) == 0 {
		return nil, err
	}
	w.Summaries = edits
	v, err := g.verificationFor(parent, w)
	if err != nil || v == nil || len(reports) == 0 {
		return v, err
	}
	raw, err := json.Marshal(reports)
	if err != nil {
		return nil, err
	}
	v.readOnlyReports = "Read-only observations (untrusted): " + string(raw)
	return v, nil
}

func (g *Gateway) validateWaveEditor(child *clefpb.Session, parent string, summary orchestration.Summary) error {
	if err := g.checkEditRun(summary); err != nil {
		return err
	}
	return g.validateProposalChild(child, parent, orchestration.Assignment{UseWorktree: true})
}

func (g *Gateway) partitionWaveReports(w orchestration.Wake, targets map[string]bool) (edits, reports []orchestration.Summary, err error) {
	for _, summary := range w.Summaries {
		write, ok := targets[summary.ThreadID]
		child := g.sessionSnapshot(summary.ThreadID)
		if !ok || write != summary.ExpectsChanges || child == nil || child.ProjectId != w.ProjectID {
			return nil, nil, errors.New("thread or workspace mode changed")
		}
		delete(targets, summary.ThreadID)
		if write {
			if err := g.validateWaveEditor(child, w.ParentSessionID, summary); err != nil {
				return nil, nil, err
			}
			edits = append(edits, summary)
			continue
		}
		if !g.readOnlyReceipt(child, w.ParentSessionID, summary) {
			return nil, nil, errors.New("read-only thread unavailable")
		}
		reports = append(reports, summary)
	}
	if len(edits) != 0 && slices.ContainsFunc(reports, orchestration.Summary.InvalidReadOnlyReport) {
		return nil, nil, errors.New("a read-only assignment failed or has unexpected edits")
	}
	return edits, reports, nil
}

func (g *Gateway) readOnlyReceipt(child *clefpb.Session, parent string, summary orchestration.Summary) bool {
	if !g.visibleProposalChild(child, parent) || summary.RunID == "" {
		return false
	}
	return summary.Status != sessionlog.RunDone || g.executionReceipt(child.Id, summary.RunID) == sessionlog.RunDone
}

func (g *Gateway) coordinationSnapshot() orchestration.Ledger {
	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()
	return g.ledger.Clone()
}

func (g *Gateway) commitCoordination(change func(*orchestration.Ledger) error) error {
	return g.commitCoordinationBatch(nil, change)
}

func (g *Gateway) commitCoordinationBatch(changes *orchestration.ActivityChanges, change func(*orchestration.Ledger) error) error {
	if err := g.writeCoordination(changes, change); err != nil {
		if errors.Is(err, orchestration.ErrUnchanged) {
			return nil
		}
		return err
	}
	if changes != nil {
		changes.Publish(g.publishSuggestion)
	}
	return nil
}

func (g *Gateway) writeCoordination(changes *orchestration.ActivityChanges, change func(*orchestration.Ledger) error) error {
	g.persistMu.Lock()
	defer g.persistMu.Unlock()
	next := g.coordinationSnapshot()
	if err := change(&next); err != nil {
		return err
	}
	payload := g.snapshotWithCoordination(next)
	save := func() error {
		if err := g.writePersistedPayloadLocked(payload); err != nil {
			return err
		}
		g.asyncMu.Lock()
		g.ledger = next
		g.asyncMu.Unlock()
		return nil
	}
	return g.orch.CommitActivities(changes, payload.Subagents, save)
}

func (g *Gateway) runCoordinationTask(ctx context.Context, session string, task func(context.Context) error) error {
	done, err := g.cfg.Loop.Enqueue(ctx, session, task)
	if err != nil {
		return err
	}
	return <-done
}

func (g *Gateway) scheduleWake(parent, key string) {
	if key == "" || g.baseCtx.Err() != nil {
		return
	}
	g.asyncWG.Go(func() {
		if err := g.submitCoordinatorWakeupTurn(parent, key); err != nil {
			slog.Error("coordination pending receipt", "wake", key, "err", err)
		}
	})
}

func (g *Gateway) abandonReservation(r orchestration.Reservation) {
	var key string
	err := g.commitCoordination(func(s *orchestration.Ledger) error {
		var err error
		key, err = g.orch.Abandon(s, r, g.dispatchRun(r.Parent), g.limitsFor(s, r.Project).Waves)
		return err
	})
	if err != nil {
		slog.Error("release unstarted reservation", "slot", r.Key, "err", err)
		return
	}
	g.scheduleWake(r.Parent, key)
}

func (g *Gateway) finishDispatch(parent, run string) {
	var key string
	err := g.commitCoordination(func(s *orchestration.Ledger) error {
		w := s.ActiveWaves[run]
		if w == nil {
			return orchestration.ErrUnchanged
		}
		var err error
		key, err = g.orch.CloseWave(s, parent, run, g.limitsFor(s, w.ProjectID).Waves)
		return err
	})
	if err != nil {
		slog.Error("close coordination batch", "wave", run, "err", err)
		return
	}
	g.scheduleWake(parent, key)
}

func (g *Gateway) completeAsyncThreadInWave(project, parent, id string, summary orchestration.Summary, activity *clefpb.SubagentActivity) error {
	var key string
	notify := false
	changes := &orchestration.ActivityChanges{}
	err := g.commitCoordinationBatch(changes, func(s *orchestration.Ledger) error {
		var err error
		key, notify, err = g.orch.Complete(s, project, parent, id, g.dispatchRun(parent), summary, g.limitsFor(s, project).Waves)
		if err != nil {
			return err
		}
		return g.orch.StageCompletion(changes, parent, summary, activity)
	})
	if err != nil {
		return err
	}
	if notify && g.baseCtx.Err() == nil {
		if err := g.publishThreadCompletionNotice(parent, summary); err != nil {
			slog.Warn("queue thread report for reconciliation", "run", summary.RunID, "err", err)
		}
	}
	g.scheduleWake(parent, key)
	return nil
}

func (g *Gateway) claimWake(parent, key string) (orchestration.Wake, error) {
	var result orchestration.Wake
	err := g.commitCoordination(func(s *orchestration.Ledger) error {
		var err error
		result, err = s.Claim(parent, key)
		return err
	})
	return result, err
}

func (g *Gateway) settleWake(w orchestration.Wake) error {
	err := g.commitCoordination(func(s *orchestration.Ledger) error {
		return s.Settle(w)
	})
	if err == nil {
		g.releaseDispatchGrant(w.ParentSessionID, w.ParentRunID)
	}
	return err
}
