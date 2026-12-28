package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const dispatchFileLimit = 40

type threadCompletionSummary struct {
	RunID             string `json:"run_id,omitempty"`
	followUp          *peerConn
	ThreadID          string   `json:"thread_id"`
	WaveID            string   `json:"wave_id,omitempty"`
	Title             string   `json:"title"`
	CLI               string   `json:"cli,omitempty"`
	Model             string   `json:"model,omitempty"`
	Effort            string   `json:"effort,omitempty"`
	Branch            string   `json:"branch"`
	Status            string   `json:"status"`
	ChangedFiles      []string `json:"changed_files,omitempty"`
	DiffSummary       string   `json:"diff_summary"`
	ProducedArtifacts []string `json:"produced_artifacts,omitempty"`
	MemoryUpdated     bool     `json:"memory_updated,omitempty"`
	OutputTail        string   `json:"output_tail,omitempty"`
	Error             string   `json:"error,omitempty"`
}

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

func (g *Gateway) prepareThreadDispatch(ctx context.Context, parentSessionID string, rawInput json.RawMessage) (parsedDispatchThread, *clefpb.SubagentActivity, error) {
	if g.proposing(parentSessionID) {
		return parsedDispatchThread{}, nil, errors.New("a suggestion cannot start a thread")
	}
	parsed, err := parseDispatchThreadInput(rawInput)
	if err != nil {
		return parsedDispatchThread{}, nil, err
	}
	if wave := g.dispatchRun(parentSessionID); wave != "" {
		parsed.wait = false
		parsed.waveID = wave
		parsed.wakePolicy = wakePolicyAllDone
	}
	if !parsed.wait {
		if capErr := g.validateWaveDispatchCapacity(parentSessionID, parsed.waveID, parsed.wakePolicy); capErr != nil {
			return parsedDispatchThread{}, nil, capErr
		}
	}
	approved, _ := ctx.Value(approvedThreadKey{}).(*clefpb.SubagentActivity)
	if approved != nil && (approved.RunId != parsed.waveID || ctx.Err() != nil) {
		return parsedDispatchThread{}, nil, errors.New("approved thread is no longer active")
	}
	parsed.approved = approved != nil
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
	child, cli, childModel, childEffort, reused, err := g.resolveOrCreateDispatchThread(ctx, projectID, parentSessionID, parsed)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	runID := fmt.Sprintf("run-%d", time.Now().UTC().UnixNano())
	mode := "read"
	if parsed.useWorktreeRequested && child.GetWorktreePath() != "" {
		mode = "write"
	}
	sendReq := &clefpb.SendPromptRequest{
		WorkspaceMode: mode, SessionId: child.GetId(), ToolId: cli, Prompt: parsed.prompt, Model: childModel, Effort: childEffort,
	}
	if err := g.recordChildDispatch(child, parentSessionID, runID, parsed, sendReq); err != nil {
		return mcp.ToolResult{}, err
	}
	if !parsed.wait {
		waveID := g.launchAsyncThreadTurn(projectID, parentSessionID, child, runID, sendReq, parsed.waveID, parsed.wakePolicy)
		g.linkStartedThread(approved, child.Id, runID)
		nextStep := "Dispatch all remaining independent assignments now. Then link each running thread as [title](solir://thread/<thread_id>) and end your turn. Solir will wake you after completion. Do not poll."
		return jsonCoordinatorResult(map[string]any{
			"thread_id": child.GetId(), "wave_id": waveID, "title": child.GetTitle(), "cli": cli, "model": childModel, "effort": childEffort,
			"branch": child.GetBranch(), "worktree_path": child.GetWorktreePath(), "worktree_mode": child.GetWorktreeMode(),
			"reused": reused, "status": sessionlog.RunRunning, "async": true, "auto_wakeup": true,
			"next_step": nextStep,
		})
	}
	g.setSessionRunStatus(child.GetId(), "running")
	startedAtMs := time.Now().UTC().UnixMilli()
	permission := g.childPermission(parentSessionID, sendReq)
	g.recordThreadSubagentStart(parentSessionID, child, cli, parsed.prompt, startedAtMs, runID, permission.mode)
	g.dispatchHook(ctx, projectID, parentSessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_START, cli, map[string]any{
		"childSessionId": child.GetId(),
		"title":          child.GetTitle(),
		"cli":            cli,
		"model":          childModel,
		"reused":         reused,
		"async":          false,
	})
	execErr := g.cfg.Loop.Submit(ctx, child.GetId(), func(runCtx context.Context) error {
		return g.executeAgentTurn(context.WithValue(runCtx, agentRunKey{}, permission), permission.peer, runID, sendReq)
	})
	summary := g.collectThreadSummary(ctx, child.GetId(), execErr, false)
	g.recordThreadSubagentCompletion(parentSessionID, child, cli, parsed.prompt, summary, execErr, startedAtMs)
	g.dispatchHook(context.WithoutCancel(ctx), projectID, parentSessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_STOP, cli, map[string]any{
		"childSessionId": child.GetId(),
		"title":          summary.Title,
		"cli":            cli,
		"status":         summary.Status,
		"error":          summary.Error,
		"async":          false,
	})
	return jsonCoordinatorResult(summary)
}

func (g *Gateway) collectThreadSummary(ctx context.Context, threadID string, execErr error, expectChanges bool) threadCompletionSummary {
	latest := g.sessionSnapshot(threadID)
	var title, cli, model, effort, branch, diffSummary string
	var files []projects.DiffFile
	if latest != nil {
		title = latest.GetTitle()
		cli = latest.GetToolId()
		model = latest.GetModel()
		effort = latest.GetEffort()
		branch = latest.GetBranch()
		if wt := strings.TrimSpace(latest.GetWorktreePath()); wt != "" {
			diffSummary, files = projects.CollectWorktreeDiff(ctx, wt, latest.GetBaseCommit())
		}
	}
	errStr := ""
	if execErr != nil {
		errStr = execErr.Error()
		if g.sessionStatus(threadID) != "failed" {
			g.setSessionRunStatus(threadID, "failed")
		}
	}
	status := g.sessionStatus(threadID)
	if expectChanges && status == sessionlog.RunDone && len(files) == 0 && execErr == nil {
		status = runBlocked
		errStr = emptyDelivery
	}
	paths := make([]string, 0, min(len(files), dispatchFileLimit))
	for _, file := range files[:min(len(files), dispatchFileLimit)] {
		paths = append(paths, g.scrubber.ScrubString(file.Path))
	}
	artifacts, memUpdated := g.snapshotSessionKnowledgeActivity(threadID)
	return threadCompletionSummary{
		ThreadID: threadID,
		Title:    title,
		CLI:      cli,
		Model:    model,
		Effort:   effort,
		Branch:   branch,
		Status:   status, ChangedFiles: paths,
		DiffSummary:       diffSummary,
		ProducedArtifacts: artifacts,
		MemoryUpdated:     memUpdated,
		OutputTail:        g.lastSessionOutput(threadID),
		Error:             errStr,
	}
}

func (g *Gateway) launchAsyncThreadTurn(
	projectID, parentSessionID string,
	child *clefpb.Session,
	runID string,
	sendReq *clefpb.SendPromptRequest,
	requestedWaveID, requestedWakePolicy string,
) string {
	cli, prompt := sendReq.GetToolId(), sendReq.GetPrompt()
	g.setSessionRunStatus(child.GetId(), "running")
	startedAtMs := time.Now().UTC().UnixMilli()
	permission := g.childPermission(parentSessionID, sendReq)
	g.recordThreadSubagentStart(parentSessionID, child, cli, prompt, startedAtMs, runID, permission.mode)
	expectChanges := sendReq.GetWorkspaceMode() == "write" && g.dispatchRun(parentSessionID) != ""
	waveID := g.registerAsyncThreadInWave(projectID, parentSessionID, child.GetId(), requestedWaveID, requestedWakePolicy)
	g.dispatchHook(g.baseCtx, projectID, parentSessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_START, cli, map[string]any{
		"childSessionId": child.GetId(),
		"waveId":         waveID,
		"title":          child.GetTitle(),
		"cli":            cli,
		"model":          child.GetModel(),
		"async":          true,
	})

	g.asyncWG.Go(func() {
		runCtx := g.baseCtx
		execErr := g.cfg.Loop.Submit(runCtx, child.GetId(), func(turnCtx context.Context) error {
			turnCtx = context.WithValue(turnCtx, agentRunKey{}, permission)
			if expectChanges {
				return g.executeBatchEdit(turnCtx, runID, sendReq)
			}
			return g.executeAgentTurn(turnCtx, nil, runID, sendReq)
		})
		summary := g.collectThreadSummary(runCtx, child.GetId(), execErr, expectChanges)
		summary.WaveID = waveID
		g.recordThreadSubagentCompletion(parentSessionID, child, cli, prompt, summary, execErr, startedAtMs)
		g.dispatchHook(context.WithoutCancel(runCtx), projectID, parentSessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_STOP, cli, map[string]any{
			"childSessionId": child.GetId(),
			"waveId":         waveID,
			"title":          summary.Title,
			"cli":            cli,
			"status":         summary.Status,
			"error":          summary.Error,
			"async":          true,
		})
		if runCtx.Err() == nil && parentSessionID != "" {
			g.publishThreadCompletionNotice(parentSessionID, runID, cli, summary)
		}
		claimed := g.admissions.CompareAndDelete(child.Id, runID)
		if claimed {
			summary.RunID = runID
			if expectChanges {
				summary.followUp = permission.peer
			}
		}
		g.completeAsyncThreadInWave(projectID, parentSessionID, waveID, summary)
		if claimed && !expectChanges {
			g.advanceChildQueue(summary, permission.peer)
		}
	})
	return waveID
}

func (g *Gateway) publishThreadCompletionNotice(parentSessionID, runID, cli string, summary threadCompletionSummary) {
	detail := fallbackStr(summary.Error, fallbackStr(strings.Join(summary.ChangedFiles, ", "), summary.Status))
	noticeText := fmt.Sprintf("%s · %s · %s", summary.ThreadID, cli, detail)
	isErr := summary.Status == sessionlog.RunFailed || (summary.Error != "" && summary.Error != emptyDelivery)
	scrubbed := g.scrubber.ScrubString(noticeText)
	blockID := "blk-notice-" + runID
	if g.cfg.Sessions != nil {
		payload := map[string]string{"role": "system", "content": scrubbed, "threadId": summary.ThreadID}
		if isErr {
			payload["isError"] = "true"
		}
		if _, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID: parentSessionID, CLI: cli, Type: "thread.notice",
			BlockID: blockID, BlockKind: sessionlog.BlockNotice,
			Payload: payload,
		}); err != nil {
			slog.Debug("append thread notice failed", "sessionId", parentSessionID, "err", err)
		}
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, parentSessionID, &clefpb.StreamBlock{
		Id: blockID, SessionId: parentSessionID, Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM,
		Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE, ToolId: cli, Content: scrubbed, Streaming: false,
		Meta:      &clefpb.StreamBlockMeta{IsError: isErr},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
}

func (g *Gateway) recordThreadSubagentStart(
	parentSessionID string,
	child *clefpb.Session,
	cli, prompt string,
	startedAtMs int64, runID, permission string,
) {
	if strings.TrimSpace(parentSessionID) == "" || child == nil {
		return
	}
	scrubbedPrompt := g.scrubber.ScrubString(prompt)
	g.upsertAndPublishSubagent(&clefpb.SubagentActivity{
		Id:              child.GetId(),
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

func (g *Gateway) recordThreadSubagentCompletion(
	parentSessionID string,
	child *clefpb.Session,
	cli, prompt string,
	summary threadCompletionSummary,
	execErr error,
	startedAtMs int64,
) {
	if strings.TrimSpace(parentSessionID) == "" || child == nil {
		return
	}
	status := mapThreadSubagentStatus(summary.Status, execErr)
	durationMs := max(time.Now().UTC().UnixMilli()-startedAtMs, 1)
	outputText := g.scrubber.ScrubString(fallbackStr(summary.OutputTail, summary.Error))
	summaryText := fallbackStr(summary.Error, fallbackStr(strings.Join(summary.ChangedFiles, ", "), summarizePromptTitle(summary.OutputTail)))
	summaryText = g.scrubber.ScrubString(summaryText)
	g.upsertAndPublishSubagent(&clefpb.SubagentActivity{
		Id:              child.GetId(),
		ParentSessionId: parentSessionID,
		ChildSessionId:  child.GetId(),
		Role:            fallbackStr(summary.Title, fallbackStr(child.GetTitle(), "thread")),
		ToolId:          fallbackStr(cli, child.GetToolId()),
		Model:           fallbackStr(summary.Model, child.GetModel()),
		Status:          status,
		Summary:         summaryText, ChangedFiles: summary.ChangedFiles,
		Prompt:          g.scrubber.ScrubString(prompt),
		Output:          outputText,
		StartedAtUnixMs: startedAtMs,
		DurationMs:      durationMs,
		UpdatedAt:       time.Now().UTC().Format(time.RFC3339),
	})
}

func mapThreadSubagentStatus(rawStatus string, execErr error) clefpb.SubagentStatus {
	if errors.Is(execErr, context.Canceled) {
		return clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
	}
	switch strings.ToLower(strings.TrimSpace(rawStatus)) {
	case "stopped", "interrupted":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
	case "failed", "error", "blocked":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_FAILED
	case "done", "completed":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED
	default:
		if execErr != nil {
			return clefpb.SubagentStatus_SUBAGENT_STATUS_FAILED
		}
		return clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED
	}
}

func (g *Gateway) recordChildDispatch(child *clefpb.Session, parent, run string, parsed parsedDispatchThread, req *clefpb.SendPromptRequest) error {
	if !parsed.approved {
		return g.recordDispatchedUserPrompt(child, run, req.ToolId, req.Prompt)
	}
	if _, busy := g.admissions.LoadOrStore(child.Id, run); busy {
		return errors.New("thread is being prepared")
	}
	err := g.acceptApprovedChild(child, parent, run, parsed, req)
	if err != nil {
		g.admissions.CompareAndDelete(child.Id, run)
	}
	return err
}

func (g *Gateway) acceptApprovedChild(child *clefpb.Session, parent, run string, parsed parsedDispatchThread, req *clefpb.SendPromptRequest) error {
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
