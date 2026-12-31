package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func (g *Gateway) executionReceipt(session, run string) string {
	if g.cfg.Sessions == nil || session == "" || run == "" {
		return runUnknown
	}
	status, err := g.cfg.Sessions.RunReceipt(session, run)
	if err != nil {
		slog.Warn("read execution receipt", "session", session, "run", run, "err", err)
		return runUnknown
	}
	return fallbackStr(status, runUnknown)
}

func (g *Gateway) recoverChild(w *orchestration.Wake, slot orchestration.Slot) {
	if slot.RunID == "" && slot.Key != "" {
		return
	}
	child := g.sessionSnapshot(slot.ThreadID)
	summary := w.RecoverChild(slot, child, g.executionReceipt(slot.ThreadID, slot.RunID))
	if summary.ExecutionUnknown() && g.runSnapshot(slot.ThreadID) == nil {
		g.setSessionRunStatus(slot.ThreadID, runInterrupted)
	}
}

func (g *Gateway) uncertainWake(w orchestration.Wake) bool {
	g.asyncMu.Lock()
	current := g.ledger.Wake(w.ParentSessionID, w.ID)
	g.asyncMu.Unlock()
	if current == nil || current.Repair != nil || current.Stage == orchestration.WakeInspection {
		return true
	}
	prior := g.runSnapshot(w.ParentSessionID)
	return prior != nil && prior.Status == runUnknown && (prior.RunId == w.RunID || prior.RunId == current.ReviewID)
}

func (g *Gateway) inspectWake(w orchestration.Wake, detail string, cause error) error {
	changes := &orchestration.ActivityChanges{}
	err := g.commitCoordinationBatch(changes, func(s *orchestration.Ledger) error {
		current := s.Wake(w.ParentSessionID, w.ID)
		if current == nil {
			return errors.New("coordination item is no longer pending")
		}
		current.Stage = orchestration.WakeInspection
		current.UnconfirmedParent = g.unconfirmedParent(*current)
		current.Detail = detail
		if current.Repair != nil {
			g.recoverChild(current, *current.Repair)
			current.Repair = nil
			g.stageRecovery(changes, *current, false)
		}
		w = current.Clone()
		return nil
	})
	if err != nil {
		return errors.Join(err, cause)
	}
	return errors.Join(g.publishInspection(w), cause)
}

func (g *Gateway) publishInspection(w orchestration.Wake) error {
	if err := g.ensureThreadReports(w); err != nil {
		return err
	}
	detail := fallbackStr(w.Detail, "An execution has no confirmed outcome.")
	return g.recordNotice(orchestration.Notice{
		Session: w.ParentSessionID, ID: "inspection-" + w.ID, Failed: true,
		Text: detail + " Check Settings > Projects before starting another attempt.",
	})
}

func (g *Gateway) stageRecovery(changes *orchestration.ActivityChanges, w orchestration.Wake, resolved bool) {
	for _, summary := range w.Summaries {
		if summary.ThreadID == "" || summary.RunID == "" {
			continue
		}
		if resolved {
			if !summary.NeedsInspection {
				continue
			}
			summary.NeedsInspection = false
			summary.Status = runInterrupted
			summary.Error = "Inspection recorded. No result verified."
		}
		child := g.sessionSnapshot(summary.ThreadID)
		g.orch.StageRecovery(changes, w, summary, child, g.runSnapshot(summary.ThreadID).GetRunId())
	}
}

func (g *Gateway) restoreAsyncCoordinationState(waves []orchestration.Wave, wakeups []orchestration.Wake, depths map[string]int) error {
	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()
	return g.orch.Restore(&g.ledger, waves, wakeups, depths)
}

func (g *Gateway) reconcilePersistedWavesOnStartup() {
	state := g.coordinationSnapshot()
	if len(state.ActiveWaves)+len(state.Pending) == 0 {
		return
	}
	changes := &orchestration.ActivityChanges{}
	for _, wave := range state.ActiveWaves {
		g.restoreUnaccepted(changes, wave)
	}
	g.orch.RecoverWaves(&state, g.recoverChild)
	inspected := g.reconcileQueue(state)
	for _, w := range inspected {
		g.stageRecovery(changes, w, true)
	}
	for _, q := range state.Pending {
		for _, w := range q {
			g.stageRecovery(changes, w, false)
		}
	}
	if err := g.commitCoordinationBatch(changes, func(s *orchestration.Ledger) error { *s = state; return nil }); err != nil {
		slog.Error("retain previous coordination receipts", "err", err)
		return
	}
	for _, q := range state.Pending {
		for _, w := range q {
			if err := g.replayRecoveredWake(w); err != nil {
				slog.Warn("coordination report still pending", "wake", w.ID, "err", err)
			}
		}
	}
}

const wakeSettled = "settled"

func (g *Gateway) reconcileWake(w *orchestration.Wake) {
	if w.Repair != nil {
		g.recoverChild(w, *w.Repair)
		w.Repair = nil
	}
	if len(w.Held) == 0 && g.hasReportReceipt(*w) {
		w.Stage = wakeSettled
		return
	}
	if w.Stage == orchestration.WakePaused {
		return
	}
	w.Stage = orchestration.WakeInspection
	w.UnconfirmedParent = g.unconfirmedParent(*w)
	if w.Detail == "" {
		w.Detail = fmt.Sprintf("Recovered interrupted coordination wave %s. Inspect the thread results in Settings > Projects. No automatic retry was started.", w.WaveID)
	}
}

func (g *Gateway) hasReportReceipt(w orchestration.Wake) bool {
	if w.HasNotice(g.cfg.Sessions, "result-") {
		return true
	}
	return w.Stage == orchestration.WakeClaimed && w.RunID != "" && g.executionReceipt(w.ParentSessionID, w.RunID) == sessionlog.RunDone
}

func (g *Gateway) replayRecoveredWake(w orchestration.Wake) error {
	if w.Stage == orchestration.WakePaused {
		if err := g.ensureThreadReports(w); err != nil {
			return err
		}
		return g.reportAndSettle(w, w.Detail, false)
	}
	return g.publishInspection(w)
}

func (g *Gateway) reconcileQueue(state orchestration.Ledger) []orchestration.Wake {
	var inspected []orchestration.Wake
	for parent, q := range state.Pending {
		for i := range q {
			if q[i].Stage == orchestration.WakeInspection && q[i].HasNotice(g.cfg.Sessions, "inspected-") {
				inspected = append(inspected, q[i])
				q[i].Stage = wakeSettled
				continue
			}
			g.reconcileWake(&q[i])
		}
		state.Pending[parent] = slices.DeleteFunc(q, func(w orchestration.Wake) bool { return w.Stage == wakeSettled })
		if len(state.Pending[parent]) == 0 {
			delete(state.Pending, parent)
		}
	}
	return inspected
}

func (g *Gateway) unconfirmedParent(w orchestration.Wake) string {
	parent := g.runSnapshot(w.ParentSessionID)
	if parent == nil || parent.Status != runUnknown || parent.RunId == "" {
		return ""
	}
	if w.RunID == parent.RunId || w.ReviewID == parent.RunId {
		return parent.RunId
	}
	return ""
}

func (g *Gateway) opCoordinationResolve(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "coordination inspection requires local confirmation"); err != nil {
		return nil, err
	}
	var in clefpb.CoordinationResolveRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.ProjectId == "" || !isSingleSafeSegment(in.InspectionId) {
		return nil, errors.New("missing coordination inspection identity")
	}
	parent, err := g.coordinationProject(in.ProjectId)
	if err != nil {
		return nil, err
	}
	g.asyncMu.Lock()
	w := g.ledger.Wake(parent, in.InspectionId)
	g.asyncMu.Unlock()
	if w == nil || w.ProjectID != in.ProjectId || w.Stage != orchestration.WakeInspection {
		return nil, errors.New("inspection has changed. Refresh the project")
	}
	if w.Inspection().StopRequired && !in.ConfirmedStopped {
		return nil, errors.New("confirm the original execution stopped before clearing this reservation")
	}
	if err = g.resolveInspection(ctx, *w); err != nil {
		return nil, err
	}
	return g.coordinationSettings(in.ProjectId, parent), nil
}

func (g *Gateway) reconcileStopped(thread, run string) error {
	current := g.runSnapshot(thread)
	if current == nil || current.RunId != run || run == "" {
		return nil
	}
	if current.Status == runUnknown {
		_, err := g.stopLocalRun(&clefpb.StopSessionRequest{SessionId: thread, ExpectedRunId: run, ReconcileInterrupted: true})
		return err
	}
	if g.turnInProgress(thread) {
		return errors.New("execution is still stopping")
	}
	return nil
}

func (g *Gateway) resolveInspection(ctx context.Context, w orchestration.Wake) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if _, busy := g.admissions.LoadOrStore(w.ParentSessionID, w.ID); busy {
		return errors.New("another action is using this project")
	}
	defer g.admissions.CompareAndDelete(w.ParentSessionID, w.ID)
	if err := g.reconcileStopped(w.ParentSessionID, w.UnconfirmedParent); err != nil {
		return err
	}
	for _, slot := range w.Held {
		if err := g.reconcileStopped(slot.ThreadID, slot.RunID); err != nil {
			return err
		}
	}
	if err := g.recordNotice(orchestration.Notice{Session: w.ParentSessionID, ID: "inspected-" + w.ID, Text: "Inspection recorded. No automatic retry or verification was performed."}); err != nil {
		return err
	}
	changes := &orchestration.ActivityChanges{}
	return g.commitCoordinationBatch(changes, func(s *orchestration.Ledger) error {
		current := s.Wake(w.ParentSessionID, w.ID)
		if current == nil || current.Stage != orchestration.WakeInspection || !slices.Equal(w.Held, current.Held) || current.UnconfirmedParent != w.UnconfirmedParent {
			return errors.New("inspection changed before confirmation")
		}
		g.stageRecovery(changes, *current, true)
		s.RemoveWake(w.ParentSessionID, w.ID)
		return nil
	})
}

func (g *Gateway) restoreUnaccepted(changes *orchestration.ActivityChanges, wave *orchestration.Wave) {
	if !wave.UnboundBatch() || g.currentCoordinator(wave.ProjectID, wave.ParentSessionID, wave.Epoch, wave.Scope) != nil || g.checkProposedRevisions(wave.Slots) != nil {
		return
	}
	g.orch.RestoreUnaccepted(changes, wave, g.sessionSnapshot(wave.ParentSessionID), g.cfg.Sessions)
}
