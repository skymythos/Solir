package clef

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const dispatchFileLimit = 40

func (g *Gateway) recordDispatchedUserPrompt(sess *clefpb.Session, runID, cli, prompt string) error {
	_, _, err := g.recordUserEvent(g.dispatchedPrompt(sess, runID, cli, prompt))
	return err
}

func (g *Gateway) dispatchedPrompt(sess *clefpb.Session, runID, cli, prompt string) sessionlog.AppendInput {
	return sessionlog.AppendInput{
		SessionID: sess.GetId(), Title: sess.GetTitle(), ProjectID: sess.GetProjectId(), CLI: cli, Type: "chat.prompt", BlockID: "blk-u-" + runID, BlockKind: sessionlog.BlockText,
		Payload: map[string]string{"role": "user", "content": g.scrubber.ScrubString(prompt), "turnId": runID, "cli": cli},
	}
}

func (g *Gateway) prepareThreadDispatch(ctx context.Context, parentSessionID string, rawInput json.RawMessage) (orchestration.Assignment, *clefpb.SubagentActivity, error) {
	if g.proposing(parentSessionID) {
		return orchestration.Assignment{}, nil, errors.New("a suggestion cannot start a thread")
	}
	parsed, err := orchestration.ParseAssignment(rawInput)
	if err != nil {
		return orchestration.Assignment{}, nil, err
	}
	wave := g.dispatchRun(parentSessionID)
	if wave == "" && strings.HasPrefix(parsed.WaveID, "run-") {
		return orchestration.Assignment{}, nil, errors.New("explicit wave identifiers cannot name a coordinator execution")
	}
	if wave != "" {
		parsed.Wait = false
		parsed.WaveID, parsed.ParentRunID = wave, wave
		parsed.WakePolicy = orchestration.WakePolicyAllDone
	}
	if err := ctx.Err(); err != nil {
		return orchestration.Assignment{}, nil, err
	}
	approved, _ := ctx.Value(approvedThreadKey{}).(*clefpb.SubagentActivity)
	if approved != nil && (approved.RunId != parsed.WaveID || ctx.Err() != nil) {
		return orchestration.Assignment{}, nil, errors.New("approved thread is no longer active")
	}
	parsed.Approved = approved != nil
	return parsed, approved, nil
}

func (g *Gateway) coordDispatchThread(
	ctx context.Context,
	projectID, parentSessionID string,
	rawInput json.RawMessage,
) (mcp.ToolResult, error) {
	parsed, approved, err := g.prepareThreadDispatch(ctx, parentSessionID, rawInput)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	reservation, err := g.reserveThread(projectID, parentSessionID, parsed, approved)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	bound := false
	defer func() {
		if !bound {
			g.abandonReservation(reservation)
		}
	}()
	child, cli, childModel, childEffort, reused, err := g.resolveOrCreateDispatchThread(ctx, projectID, parentSessionID, parsed)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	runID := g.orch.NextID("run")
	mode := "read"
	if parsed.UseWorktree && (child.GetWorktreePath() != "" || child.WorkspaceId != "") {
		mode = "write"
	}
	sendReq := &clefpb.SendPromptRequest{
		WorkspaceMode: mode, SessionId: child.GetId(), ToolId: cli, Prompt: parsed.Prompt, Model: childModel, Effort: childEffort,
	}
	if err := ctx.Err(); err != nil {
		return mcp.ToolResult{}, err
	}
	if err := g.bindReservation(reservation, child, runID); err != nil {
		return mcp.ToolResult{}, err
	}
	if err := g.recordChildDispatch(ctx, child, parentSessionID, runID, parsed, sendReq); err != nil {
		return mcp.ToolResult{}, err
	}
	bound = true
	g.decisions.Dispatched(parsed.ParentRunID, child.Id, reused)
	g.linkStartedThread(approved, child.Id, runID)
	execution := threadExecution{reservation: reservation, origin: parsed.ParentRunID, child: child, run: runID, request: sendReq, permission: g.scopedPermission(parentSessionID, reservation.Wave, sendReq), async: !parsed.Wait, reused: reused, approved: approved != nil}
	if !parsed.Wait {
		waveID := reservation.Wave
		g.asyncWG.Go(func() { g.runChild(g.baseCtx, execution) })
		nextStep := "Dispatch all remaining independent assignments now. Then link each running thread as [title](solir://thread/<thread_id>) and end your turn. Solir will wake you after completion. Do not poll."
		return jsonCoordinatorResult(map[string]any{
			"thread_id": child.GetId(), "wave_id": waveID, "title": child.GetTitle(), "cli": cli, "model": childModel, "effort": childEffort,
			"branch": child.GetBranch(), "worktree_path": child.GetWorktreePath(), "worktree_mode": child.GetWorktreeMode(),
			"reused": reused, "status": sessionlog.RunRunning, "async": true, "auto_wakeup": true,
			"next_step": nextStep,
		})
	}
	return jsonCoordinatorResult(g.runChild(ctx, execution))
}

type threadExecution struct {
	reservation             orchestration.Reservation
	child                   *clefpb.Session
	run, origin             string
	request                 *clefpb.SendPromptRequest
	permission              agentRun
	async, reused, approved bool
}

func (g *Gateway) runChild(ctx context.Context, x threadExecution) orchestration.Summary {
	r, child, req := x.reservation, x.child, x.request
	cli, prompt := req.ToolId, req.Prompt
	started := time.Now().UTC().UnixMilli()
	g.recordThreadSubagentStart(r.Parent, child, cli, prompt, started, x.run, x.permission.mode, x.origin)
	g.dispatchHook(ctx, r.Project, r.Parent, clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_START, cli, map[string]any{
		"childSessionId": child.Id, "waveId": r.Wave, "title": child.Title, "cli": cli, "model": req.Model, "async": x.async, "reused": x.reused,
	})
	guard := func() error { return g.guardDispatch(r, x.run, req, x.permission) }
	write := req.WorkspaceMode == "write"
	execErr := g.runCoordinationTask(ctx, child.Id, func(turn context.Context) error {
		if err := guard(); err != nil {
			return err
		}
		turn = context.WithValue(withLaunchGuard(turn, guard), agentRunKey{}, x.permission)
		if write && child.WorkspaceId == "" {
			return g.executeBatchEdit(turn, x.run, req)
		}
		return g.executeAgentTurn(turn, x.permission.peer, x.run, req)
	})
	if execErr != nil {
		execErr = g.finishRejectedDispatch(child.Id, x.run, execErr)
	}
	summary := g.collectThreadSummary(ctx, child.Id, x.run, execErr, write)
	summary.WaveID = r.Wave
	if x.approved && write {
		peer := x.permission.peer
		summary.AfterReview = func(result orchestration.Summary) { g.advanceChildQueue(result, peer) }
	}
	activity := g.threadCompletionActivity(r.Parent, child, cli, prompt, summary, execErr, started)
	g.admissions.CompareAndDelete(child.Id, x.run)
	err := g.completeAsyncThreadInWave(r.Project, r.Parent, r.Wave, summary, activity)
	if err != nil {
		slog.Error("record child completion", "run", x.run, "err", err)
		summary.NeedsInspection = true
		summary.Status, summary.Error = runUnknown, "Could not record the result. Inspect this thread before continuing."
		g.upsertAndPublishSubagent(g.threadCompletionActivity(r.Parent, child, cli, prompt, summary, err, started))
	}
	g.dispatchHook(context.WithoutCancel(ctx), r.Project, r.Parent, clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_STOP, cli, map[string]any{
		"childSessionId": child.Id, "waveId": r.Wave, "title": summary.Title, "cli": cli, "status": summary.Status, "error": summary.Error, "async": x.async,
	})
	if err == nil && x.approved && !write {
		g.advanceChildQueue(summary, x.permission.peer)
	}
	return summary
}

func (g *Gateway) finishRejectedDispatch(thread, run string, cause error) error {
	if g.cfg.Sessions == nil {
		return cause
	}
	latest := g.cfg.Sessions.History(thread).Latest
	if latest.ID != run || latest.Status != sessionlog.RunAccepted {
		return cause
	}
	return errors.Join(cause, g.appendPhase(thread, run, sessionlog.RunFailed))
}

func (g *Gateway) collectThreadSummary(ctx context.Context, threadID, runID string, execErr error, expectChanges bool) orchestration.Summary {
	latest := g.sessionSnapshot(threadID)
	var title, cli, model, effort, branch string
	var diff projects.DiffManifest
	if latest != nil {
		title = latest.GetTitle()
		cli = latest.GetToolId()
		model = latest.GetModel()
		effort = latest.GetEffort()
		branch = latest.GetBranch()
		if latest.WorkspaceId != "" && expectChanges {
			diff = g.workspaceDelivery(ctx, latest, runID)
		}
		if wt := strings.TrimSpace(latest.GetWorktreePath()); wt != "" {
			diff = projects.ReadWorktreeDiff(ctx, wt, latest.GetBaseCommit())
		}
	}
	current := g.runSnapshot(threadID)
	if runID == "" || current.GetRunId() != runID {
		return orchestration.Summary{ThreadID: threadID, RunID: runID, Title: title, Status: runInterrupted, Error: "Execution was replaced or has no binding", ExpectsChanges: expectChanges, NeedsInspection: current == nil}
	}
	files := diff.Files
	status, errStr, inspect := orchestration.DeliveryStatus(current, execErr, expectChanges, diff.Complete, len(files) > 0)
	paths := make([]string, 0, min(len(files), dispatchFileLimit))
	for _, file := range files[:min(len(files), dispatchFileLimit)] {
		paths = append(paths, g.scrubber.ScrubString(file.Path))
	}
	artifacts, memUpdated := g.snapshotSessionKnowledgeActivity(threadID)
	return orchestration.Summary{
		ThreadID: threadID, RunID: runID, ExpectsChanges: expectChanges, NeedsInspection: inspect,
		Title:  title,
		CLI:    cli,
		Model:  model,
		Effort: effort,
		Branch: branch,
		Status: status, ChangedFiles: paths,
		DiffSummary:       diff.Summary,
		ProducedArtifacts: artifacts,
		MemoryUpdated:     memUpdated,
		OutputTail:        g.lastSessionOutput(threadID),
		Error:             g.scrubber.ScrubString(errStr),
	}
}

func (g *Gateway) recordThreadSubagentStart(
	parentSessionID string,
	child *clefpb.Session,
	cli, prompt string,
	startedAtMs int64, runID, permission, origin string,
) {
	if strings.TrimSpace(parentSessionID) == "" || child == nil {
		return
	}
	var requests []string
	if origin != "" {
		requests = []string{origin}
	}
	scrubbedPrompt := g.scrubber.ScrubString(prompt)
	g.upsertAndPublishSubagent(&clefpb.SubagentActivity{
		Id:              child.GetId(),
		RequestRunIds:   requests,
		ParentSessionId: parentSessionID,
		ChildSessionId:  child.GetId(),
		Role:            fallbackStr(child.GetTitle(), "thread"),
		ToolId:          fallbackStr(cli, child.GetToolId()),
		Model:           child.GetModel(),
		Status:          clefpb.SubagentStatus_SUBAGENT_STATUS_RUNNING,
		Summary:         summarizePromptTitle(scrubbedPrompt), RunId: runID, Permission: permission,
		Prompt:          scrubbedPrompt,
		StartedAtUnixMs: startedAtMs,
		UpdatedAt:       time.Now().UTC().Format(time.RFC3339),
	})
}

func (g *Gateway) recordChildDispatch(ctx context.Context, child *clefpb.Session, parent, run string, parsed orchestration.Assignment, req *clefpb.SendPromptRequest) error {
	if _, busy := g.admissions.LoadOrStore(child.Id, run); busy {
		return errors.New("thread is being prepared")
	}
	if choice, ok := ctx.Value(decisionChoiceKey{}).(decisionSelection); ok {
		g.decisions.commit.Lock()
		defer g.decisions.commit.Unlock()
		if err := g.recheckDecisionChoice(ctx, child, parent, parsed, choice); err != nil {
			g.admissions.CompareAndDelete(child.Id, run)
			return err
		}
	}
	var err error
	if parsed.Approved {
		err = g.acceptApprovedChild(child, parent, run, parsed, req)
	} else {
		event := g.dispatchedPrompt(child, run, req.ToolId, req.Prompt)
		event.Run = g.acceptedFact(run, req)
		var receipt *clefpb.SendPromptResponse
		receipt, _, err = g.recordUserEvent(event)
		if err == nil && child.WorkspaceId != "" && parsed.UseWorktree {
			g.recordSessionCheckpoint(persistedCheckpoint{SessionID: child.Id, CheckpointID: run, UserEventSeq: receipt.GetUserEventSeq()})
		}
	}
	if err != nil {
		g.admissions.CompareAndDelete(child.Id, run)
	}
	return err
}

func (g *Gateway) acceptApprovedChild(child *clefpb.Session, parent, run string, parsed orchestration.Assignment, req *clefpb.SendPromptRequest) error {
	current, err := g.requireProjectThread(child.ProjectId, child.Id)
	if err != nil {
		return err
	}
	if err := g.validateProposalChild(current, parent, parsed); err != nil {
		return err
	}
	if err := g.checkPreviousDestination(current, req); err != nil {
		return err
	}
	event := g.dispatchedPrompt(current, run, req.ToolId, req.Prompt)
	event.Run = g.acceptedFact(run, req)
	if g.cfg.Sessions != nil && g.cfg.Sessions.History(parent).Reviewed != "" {
		event.Run.Reviewed = "Use only the assignment and this thread after a reviewed handoff."
	}
	_, _, err = g.recordUserEvent(event)
	return err
}

func (g *Gateway) threadCompletionActivity(
	parentSessionID string,
	child *clefpb.Session,
	cli, prompt string,
	summary orchestration.Summary,
	execErr error,
	startedAtMs int64,
) *clefpb.SubagentActivity {
	if strings.TrimSpace(parentSessionID) == "" || child == nil {
		return nil
	}
	if summary.RunID != "" && summary.ThreadID != child.Id {
		return nil
	}
	status := orchestration.SubagentStatus(summary.Status, execErr)
	durationMs := max(time.Now().UTC().UnixMilli()-startedAtMs, 1)
	outputText := g.scrubber.ScrubString(fallbackStr(summary.OutputTail, summary.Error))
	summaryText := fallbackStr(summary.Error, fallbackStr(strings.Join(summary.ChangedFiles, ", "), summarizePromptTitle(summary.OutputTail)))
	summaryText = g.scrubber.ScrubString(summaryText)
	return &clefpb.SubagentActivity{
		Id:              child.GetId(),
		ParentSessionId: parentSessionID,
		ChildSessionId:  child.GetId(),
		Role:            fallbackStr(summary.Title, fallbackStr(child.GetTitle(), "thread")),
		ToolId:          fallbackStr(cli, child.GetToolId()),
		Model:           fallbackStr(summary.Model, child.GetModel()),
		Status:          status,
		RunId:           summary.RunID, ExpectsChanges: summary.ExpectsChanges, NeedsInspection: summary.NeedsInspection, DeliveryError: g.scrubber.ScrubString(summary.Error),
		Summary: summaryText, ChangedFiles: summary.ChangedFiles, EmptyDelivery: summary.IsEmptyDelivery(),
		Prompt:          g.scrubber.ScrubString(prompt),
		Output:          outputText,
		StartedAtUnixMs: startedAtMs,
		DurationMs:      durationMs,
		UpdatedAt:       time.Now().UTC().Format(time.RFC3339),
	}
}
