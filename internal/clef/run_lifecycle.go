package clef

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

const (
	runInterrupted     = orchestration.Interrupted
	runBlocked         = orchestration.Blocked
	runWaitingApproval = "waiting_approval"
	runStopping        = "stopping"
	runFinishing       = "finishing"
	runUnknown         = orchestration.Unknown
	runSuperseded      = "superseded"
)

func requestDigest(req *clefpb.SendPromptRequest) string {
	data, err := proto.MarshalOptions{Deterministic: true}.Marshal(req)
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256(data))
}

func (g *Gateway) acceptedFact(id string, in *clefpb.SendPromptRequest) *sessionlog.RunFact {
	return &sessionlog.RunFact{ID: id, Status: sessionlog.RunAccepted, Tool: in.ToolId, Model: in.Model, Effort: in.Effort, Mode: in.WorkspaceMode, Role: in.GetAgentProfileId(), Receiver: g.receiver(in), RequestDigest: requestDigest(in), Reviewed: g.scrubber.ScrubString(in.HandoffContext)}
}

func factEvent(sid string, f *sessionlog.RunFact, seq int64) *clefpb.TurnEvent {
	if f == nil || f.ID == "" {
		return nil
	}
	return &clefpb.TurnEvent{SessionId: sid, RunId: f.ID, ToolId: f.Tool, Model: f.Model, Effort: f.Effort, Status: f.Status, AcceptedSeq: seq}
}

func (g *Gateway) promptLookup(in *clefpb.SendPromptRequest, key string) (*clefpb.SendPromptResponse, error) {
	if key == "" || g.cfg.Sessions == nil {
		return nil, nil
	}
	ev, ok := g.cfg.Sessions.RecordedEvent(in.SessionId, key)
	if !ok {
		return nil, nil
	}
	if ev.Run == nil || ev.Run.RequestDigest == "" || ev.Run.RequestDigest != requestDigest(in) {
		return nil, errors.New("idempotency key already used for different input")
	}
	return g.receiptFor(ev)
}

func (g *Gateway) receiptFor(ev sessionlog.EventEnvelope) (*clefpb.SendPromptResponse, error) {
	r, err := promptReceipt(ev, "chat.prompt")
	if err != nil {
		return nil, err
	}
	latest := g.runSnapshot(ev.SessionID)
	if latest.GetRunId() == r.RunId {
		r.Run = latest
		return r, nil
	}
	if r.Run != nil {
		r.Run.Status = runSuperseded
	}
	return r, nil
}

func (g *Gateway) opSessionReceipt(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SessionReceiptRequest
	if err := proto.Unmarshal(req.Payload, &in); err != nil {
		return nil, err
	}
	if _, err := g.activeSession(in.SessionId); err != nil {
		return nil, err
	}
	if g.cfg.Sessions == nil || strings.TrimSpace(in.RequestKey) == "" {
		return nil, errors.New("receipt unavailable")
	}
	_, preparing := g.admissions.Load(in.SessionId)
	ev, found := g.cfg.Sessions.RecordedEvent(in.SessionId, in.RequestKey)
	if !found && !preparing {
		return nil, &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_NOT_FOUND, Reason: "PROMPT_NOT_RECORDED", I18NKey: "err.prompt_not_recorded", Detail: "No send was recorded. Your draft is still available."}
	}
	if !found {
		return nil, errors.New("request is still being prepared")
	}
	return g.receiptFor(ev)
}

func (g *Gateway) runSnapshot(sid string) *clefpb.TurnEvent {
	g.runStateMu.RLock()
	a := g.sessionActivity[sid]
	g.runStateMu.RUnlock()
	if a.runID != "" {
		return &clefpb.TurnEvent{SessionId: sid, RunId: a.runID, ToolId: a.tool, Model: a.model, Effort: a.effort, Status: a.status, AcceptedSeq: a.acceptedSeq}
	}
	if g.cfg.Sessions == nil {
		return nil
	}
	f := g.cfg.Sessions.History(sid).Latest
	return factEvent(sid, &f, f.AcceptedSeq)
}

func (g *Gateway) appendPhase(sid, id, phase string) error {
	if g.cfg.Sessions == nil {
		return errors.New("session log unavailable")
	}
	f := &sessionlog.RunFact{ID: id, Status: phase}
	if phase == sessionlog.RunDone {
		g.runStateMu.RLock()
		f.Native = g.sessionActivity[sid].native
		g.runStateMu.RUnlock()
	}
	_, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{SessionID: sid, Type: "run." + phase, Run: f})
	return err
}

func (g *Gateway) restoreLocalRuns() {
	if g.cfg.Sessions == nil {
		return
	}
	for sid, sess := range g.sessionsMeta {
		if change := sess.GetVerifiedChange(); change != nil && change.VerifyScriptSha256 != "" && g.checkVerificationOrigin(g.sessionSnapshot(sid), change.VerificationRunId, change.ManualBranch) != nil {
			sess.VerifiedChange = nil
		}
		h := g.cfg.Sessions.History(sid)
		if f := h.Successful; f.ID != "" {
			sess.ToolId, sess.Model, sess.Effort = f.Tool, f.Model, f.Effort
		}
		f := h.Latest
		if f.ID == "" {
			continue
		}
		a := sessionActivity{status: f.Status, tool: f.Tool, model: f.Model, effort: f.Effort, acceptedSeq: f.AcceptedSeq}
		if f.Status == sessionlog.RunAccepted && g.appendPhase(sid, f.ID, sessionlog.RunFailed) == nil {
			a.status = sessionlog.RunFailed
		}
		if a.status == sessionlog.RunAccepted || a.status == sessionlog.RunRunning {
			a.status = runUnknown
			a.runID = f.ID
		}
		g.sessionActivity[sid] = a
	}
}

func (g *Gateway) reserveRun(parent context.Context, id string, in *clefpb.SendPromptRequest) (context.Context, error) {
	if !g.asyncWG.Begin() {
		return nil, errRuntimeDraining
	}
	defer g.asyncWG.End()
	sid := in.SessionId
	fact := g.acceptedFact(id, in)
	g.runStateMu.Lock()
	defer g.runStateMu.Unlock()
	a := g.sessionActivity[sid]
	if a.runID != "" {
		return nil, errors.New("stop the current execution before sending")
	}
	if g.cfg.Sessions == nil {
		return nil, errors.New("session log unavailable")
	}
	f := g.cfg.Sessions.History(sid).Latest
	if f.ID != id {
		ev, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{SessionID: sid, Type: "run.accepted", Run: fact})
		if err != nil {
			return nil, err
		}
		f.AcceptedSeq = ev.Seq
	} else if f.Status != sessionlog.RunAccepted {
		return nil, errors.New("run already dispatched")
	}
	ctx, cancel := context.WithCancel(parent)
	a.prediction.stop()
	a.prediction = nil
	a.native = nil
	a.cancel, a.runID, a.status, a.lastOutput = cancel, id, sessionlog.RunAccepted, ""
	a.finishingOK = false
	a.effort = in.Effort
	a.tool, a.model, a.acceptedSeq = in.ToolId, in.Model, f.AcceptedSeq
	g.sessionActivity[sid] = a
	return ctx, nil
}

func (g *Gateway) markDispatch(sid, id string) error {
	g.runStateMu.Lock()
	a := g.sessionActivity[sid]
	if a.runID != id || a.status == runStopping {
		g.runStateMu.Unlock()
		return context.Canceled
	}
	if err := g.appendPhase(sid, id, "running"); err != nil {
		g.runStateMu.Unlock()
		return err
	}
	a.status = sessionlog.RunRunning
	g.sessionActivity[sid] = a
	g.runStateMu.Unlock()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_STARTED, sid, g.runSnapshot(sid))
	return nil
}

func (g *Gateway) stopLocalRun(in *clefpb.StopSessionRequest) (proto.Message, error) {
	a, err := g.requestStop(in)
	if err != nil {
		return nil, err
	}
	if a.cancel != nil {
		return &clefpb.TurnEvent{SessionId: in.SessionId, RunId: a.runID, Status: a.status, ToolId: a.tool, Model: a.model, Effort: a.effort, AcceptedSeq: a.acceptedSeq}, nil
	}
	req := &clefpb.SendPromptRequest{SessionId: in.SessionId, ToolId: a.tool, Model: a.model, Effort: a.effort}
	if err = g.finishLocalRun(req, a.runID, context.Canceled, nil, 0); !errors.Is(err, context.Canceled) {
		return nil, err
	}
	return g.runSnapshot(in.SessionId), nil
}

func (g *Gateway) requestStop(in *clefpb.StopSessionRequest) (sessionActivity, error) {
	g.launchMu.Lock()
	defer g.launchMu.Unlock()
	g.runStateMu.Lock()
	defer g.runStateMu.Unlock()
	a := g.sessionActivity[in.SessionId]
	if a.runID == "" || a.runID != in.ExpectedRunId || a.status == runFinishing {
		return a, errors.New("target run is no longer active")
	}
	if a.cancel == nil && (a.status != runUnknown || !in.ReconcileInterrupted) {
		return a, errors.New("execution requires reconciliation")
	}
	a.status = runStopping
	if a.cancel != nil {
		a.cancel()
	}
	g.sessionActivity[in.SessionId] = a
	return a, nil
}

func (a sessionActivity) mayFinish(id string) bool {
	return id != "" && a.runID == id && a.status != runFinishing && a.status != runUnknown
}

func (g *Gateway) finishLocalRun(in *clefpb.SendPromptRequest, id string, execErr error, usage *clefpb.ContextUsage, elapsed int64) error {
	sid := in.SessionId
	g.runStateMu.Lock()
	a := g.sessionActivity[sid]
	if !a.mayFinish(id) {
		g.runStateMu.Unlock()
		return execErr
	}
	if a.status == runStopping {
		execErr = context.Canceled
	}
	a.status = runFinishing
	a.finishingOK = execErr == nil
	if a.cancel != nil {
		a.cancel()
		a.cancel = nil
	}
	g.sessionActivity[sid] = a
	g.runStateMu.Unlock()
	event := &clefpb.TurnEvent{SessionId: sid, RunId: id, ToolId: in.ToolId, Model: in.Model, Effort: in.Effort, AcceptedSeq: a.acceptedSeq, DurationMs: elapsed, Usage: usage, Status: sessionlog.RunDone}
	if execErr != nil {
		event.Status = sessionlog.RunFailed
		event.Error = g.scrubber.ScrubString(execErr.Error())
		if errors.Is(execErr, context.Canceled) {
			event.Status = sessionlog.RunStopped
			event.Error = ""
		}
		if g.adapters != nil && discardFailedSession(execErr) {
			g.adapters.DropSession(sid)
		}
	}
	if in.Prompt != "" {
		g.finishTurnSnapshot(sid, id)
	}
	if err := g.appendPhase(sid, id, event.Status); err != nil {
		event.Status = runUnknown
		event.Error = "could not record execution outcome"
		execErr = err
	} else if execErr == nil {
		g.syncSessionRuntimeSelection(sid, in.ToolId, in.Model, in.Effort)
		g.incrementSessionProfileCompletedCount(sid)
	}
	g.runStateMu.Lock()
	a = g.sessionActivity[sid]
	a.complete(event.Status)
	g.sessionActivity[sid] = a
	g.runStateMu.Unlock()
	if event.Status == sessionlog.RunDone {
		g.refreshSparseThreadVerifiedChange(g.baseCtx, sid)
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED, sid, event)
	sess := g.sessionSnapshot(sid)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, sess)
	g.dispatchTurnCompletionHooks(g.baseCtx, sess.GetProjectId(), sid, id, in.ToolId, in.Model, event.Status, event.Error, elapsed, execErr)
	return execErr
}

func (a *sessionActivity) complete(status string) {
	a.coordination = nil
	a.status = status
	if status != sessionlog.RunDone {
		a.prediction.stop()
		a.prediction = nil
	}
	if status != runUnknown {
		a.runID = ""
	}
}

func discardFailedSession(err error) bool {
	_, limited := adapters.IsRateLimitError(err)
	return !limited && !errors.Is(err, adapters.ErrSessionConfiguration)
}
