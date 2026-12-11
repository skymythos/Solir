package clef

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/piruntime"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const maxCoordinatorOutputTail = 1200

type threadCompletionSummary struct {
	ThreadID    string `json:"thread_id"`
	Title       string `json:"title"`
	Branch      string `json:"branch"`
	Status      string `json:"status"`
	DiffSummary string `json:"diff_summary"`
	OutputTail  string `json:"output_tail,omitempty"`
	Error       string `json:"error,omitempty"`
}

type dispatchThreadInput struct {
	Title       string `json:"title"`
	Prompt      string `json:"prompt"`
	CLI         string `json:"cli"`
	UseWorktree *bool  `json:"use_worktree"`
	Wait        *bool  `json:"wait"`
}

func coordinatorToolsList() []piruntime.ToolDef {
	base := []piruntime.ToolDef{
		{
			Name:        "project_dispatch_thread",
			Label:       "Dispatch Thread Session",
			Description: "Create an isolated Git worktree thread session under this project and run a coding task on it. Set wait=false for parallel fan-out.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"prompt"},
				"properties": map[string]any{
					"title":        map[string]any{"type": "string", "description": "Short descriptive title for the thread"},
					"prompt":       map[string]any{"type": "string", "description": "Task prompt to execute inside the thread"},
					"cli":          map[string]any{"type": "string", "description": "Optional CLI id (claude, codex, gemini, agy)"},
					"use_worktree": map[string]any{"type": "boolean", "description": "Create an isolated Git worktree (defaults to true for Git repos)"},
					"wait":         map[string]any{"type": "boolean", "description": "Wait for thread completion before returning (default true)"},
				},
			},
		},
		{
			Name:        "project_list_threads",
			Label:       "List Project Threads",
			Description: "List active thread sessions for this project with live status and Git diff summary.",
			Parameters:  map[string]any{"type": "object", "properties": map[string]any{}},
		},
		{
			Name:        "project_inspect_thread",
			Label:       "Inspect Thread Session",
			Description: "Inspect a thread session's live status, latest output, and worktree diff patch.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"thread_id"},
				"properties": map[string]any{
					"thread_id": map[string]any{"type": "string", "description": "Target thread session ID"},
				},
			},
		},
		{
			Name:        "project_stop_thread",
			Label:       "Stop Thread Session",
			Description: "Stop a running thread session cleanly.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"thread_id"},
				"properties": map[string]any{
					"thread_id": map[string]any{"type": "string", "description": "Target thread session ID"},
				},
			},
		},
		{
			Name:        "project_merge_thread",
			Label:       "Merge Thread Worktree",
			Description: "Squash-merge a completed worktree thread back into the project's base repository.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"thread_id"},
				"properties": map[string]any{
					"thread_id":        map[string]any{"type": "string", "description": "Target thread session ID"},
					"commit_message":   map[string]any{"type": "string", "description": "Optional merge commit message"},
					"cleanup_worktree": map[string]any{"type": "boolean", "description": "Archive thread and remove worktree after merge"},
				},
			},
		},
	}
	return append(base, projectKnowledgeToolsList()...)
}

func (g *Gateway) setSessionRunStatus(sessionID, status string) {
	if sessionID == "" {
		return
	}
	g.runStateMu.Lock()
	g.sessionRunStatus[sessionID] = status
	g.runStateMu.Unlock()
}

func (g *Gateway) sessionStatus(sessionID string) string {
	g.runStateMu.RLock()
	st := g.sessionRunStatus[sessionID]
	g.runStateMu.RUnlock()
	if st == "" {
		return "done"
	}
	return st
}

func (g *Gateway) setSessionLastOutput(sessionID, output string) {
	if sessionID == "" {
		return
	}
	g.runStateMu.Lock()
	g.sessionLastOutput[sessionID] = truncateOutputTail(output, maxCoordinatorOutputTail)
	g.runStateMu.Unlock()
}

func (g *Gateway) lastSessionOutput(sessionID string) string {
	g.runStateMu.RLock()
	out := g.sessionLastOutput[sessionID]
	g.runStateMu.RUnlock()
	return out
}

func truncateOutputTail(raw string, maxLen int) string {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) <= maxLen {
		return trimmed
	}
	return "..." + trimmed[len(trimmed)-maxLen:]
}

func (g *Gateway) projectSnapshot(projectID string) *clefpb.Project {
	g.stateMu.RLock()
	proj := g.projectsMeta[projectID]
	g.stateMu.RUnlock()
	return proj
}

func (g *Gateway) requireProjectThread(projectID, threadID string) (*clefpb.Session, error) {
	tid := strings.TrimSpace(threadID)
	if tid == "" {
		return nil, fmt.Errorf("thread_id is required")
	}
	sess := g.sessionSnapshot(tid)
	if sess == nil || sess.GetProjectId() != projectID {
		return nil, fmt.Errorf("thread %q does not belong to project %q", tid, projectID)
	}
	return sess, nil
}

func (g *Gateway) authorizeCoordinatorSessionScope(projectID, sessionID, toolName string) error {
	trimmedSID := strings.TrimSpace(sessionID)
	if trimmedSID == "" {
		return nil
	}
	sess := g.sessionSnapshot(trimmedSID)
	if sess == nil || sess.GetProjectId() != projectID {
		return fmt.Errorf("session %q does not belong to project %q", trimmedSID, projectID)
	}
	switch toolName {
	case "project_dispatch_thread", "project_list_threads", "project_inspect_thread", "project_stop_thread", "project_merge_thread":
		if !isProjectMainChatSession(sess) {
			return fmt.Errorf("tool %q is restricted to project main coordinator sessions", toolName)
		}
	}
	return nil
}

func (g *Gateway) executeCoordinatorTool(
	ctx context.Context,
	projectID, parentSessionID, name string,
	rawInput json.RawMessage,
) (piruntime.ToolResult, error) {
	if projectID == "" || g.ProjectDir(projectID) == "" {
		return piruntime.ToolResult{}, fmt.Errorf("unknown or unconfigured project %q", projectID)
	}
	if err := g.authorizeCoordinatorSessionScope(projectID, parentSessionID, name); err != nil {
		return piruntime.ToolResult{}, err
	}
	if res, handled, err := g.executeKnowledgeCoordinatorTool(projectID, parentSessionID, name, rawInput); handled {
		return res, err
	}
	return g.executeThreadCoordinatorTool(ctx, projectID, parentSessionID, name, rawInput)
}

func (g *Gateway) executeKnowledgeCoordinatorTool(
	projectID, parentSessionID, name string,
	rawInput json.RawMessage,
) (piruntime.ToolResult, bool, error) {
	switch name {
	case "project_memory_read":
		res, err := g.coordReadProjectMemory(projectID)
		return res, true, err
	case "project_memory_write":
		res, err := g.coordWriteProjectMemory(projectID, parentSessionID, rawInput)
		return res, true, err
	case "project_artifact_list":
		res, err := g.coordListProjectArtifacts(projectID)
		return res, true, err
	case "project_artifact_read":
		res, err := g.coordReadProjectArtifact(projectID, rawInput)
		return res, true, err
	case "project_artifact_write":
		res, err := g.coordWriteProjectArtifact(projectID, parentSessionID, rawInput)
		return res, true, err
	default:
		return piruntime.ToolResult{}, false, nil
	}
}

func (g *Gateway) executeThreadCoordinatorTool(
	ctx context.Context,
	projectID, parentSessionID, name string,
	rawInput json.RawMessage,
) (piruntime.ToolResult, error) {
	switch name {
	case "project_dispatch_thread":
		return g.coordDispatchThread(ctx, projectID, parentSessionID, rawInput)
	case "project_list_threads":
		return g.coordListThreads(ctx, projectID)
	case "project_inspect_thread":
		return g.coordInspectThread(ctx, projectID, rawInput)
	case "project_stop_thread":
		return g.coordStopThread(projectID, rawInput)
	case "project_merge_thread":
		return g.coordMergeThread(ctx, projectID, rawInput)
	default:
		return piruntime.ToolResult{}, fmt.Errorf("unknown coordinator tool %q", name)
	}
}

func (g *Gateway) resolveDispatchDefaults(projectID, parentSessionID string, in dispatchThreadInput) (title, prompt, cli string, useWorktree, wait bool, err error) {
	prompt = strings.TrimSpace(in.Prompt)
	if prompt == "" {
		return "", "", "", false, false, fmt.Errorf("prompt is required")
	}
	title = strings.TrimSpace(in.Title)
	if title == "" {
		title = "Thread Task"
	}
	cli = strings.TrimSpace(in.CLI)
	if cli == "" {
		if parent := g.sessionSnapshot(parentSessionID); parent != nil {
			cli = parent.GetToolId()
		}
	}
	proj := g.projectSnapshot(projectID)
	if cli == "" && proj != nil {
		cli = proj.GetCoordinatorTool()
	}
	cli = fallbackStr(cli, "claude")

	useWorktree = proj != nil && proj.GetIsGitRepo()
	if in.UseWorktree != nil {
		useWorktree = *in.UseWorktree
	}
	wait = true
	if in.Wait != nil {
		wait = *in.Wait
	}
	return title, prompt, cli, useWorktree, wait, nil
}

func (g *Gateway) recordDispatchedUserPrompt(childID, runID, cli, prompt string) {
	scrubbed := g.scrubber.ScrubString(prompt)
	if g.cfg.Sessions != nil {
		if _, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID: childID, CLI: cli, Type: "chat.prompt",
			BlockID: "blk-u-" + runID, BlockKind: sessionlog.BlockText,
			Payload: map[string]string{"role": "user", "content": scrubbed},
		}); err != nil {
			slog.Debug("append dispatched prompt failed", "sessionId", childID, "err", err)
		}
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, childID, &clefpb.StreamBlock{
		Id: "blk-u-" + runID, SessionId: childID, Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER,
		Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT, ToolId: cli, Content: scrubbed, Streaming: false,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
}

func (g *Gateway) coordDispatchThread(
	ctx context.Context,
	projectID, parentSessionID string,
	rawInput json.RawMessage,
) (piruntime.ToolResult, error) {
	var in dispatchThreadInput
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return piruntime.ToolResult{}, fmt.Errorf("invalid dispatch input: %w", err)
	}
	title, prompt, cli, useWorktree, wait, err := g.resolveDispatchDefaults(projectID, parentSessionID, in)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	if parentSessionID == "" {
		parentSessionID = g.projectMainSessionID(projectID)
	}
	child, err := g.createSessionInternal(ctx, &clefpb.CreateSessionRequest{
		Title: title, ProjectId: projectID, ParentSessionId: parentSessionID, ToolId: cli, UseWorktree: useWorktree,
	})
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	runID := fmt.Sprintf("run-%d", time.Now().UTC().UnixNano())
	g.recordDispatchedUserPrompt(child.GetId(), runID, cli, prompt)
	sendReq := &clefpb.SendPromptRequest{
		SessionId: child.GetId(), ProjectId: projectID, ToolId: cli, Prompt: prompt,
	}
	if !wait {
		g.launchAsyncThreadTurn(projectID, parentSessionID, child, runID, cli, prompt, sendReq)
		return jsonCoordinatorResult(map[string]any{
			"thread_id": child.GetId(), "title": child.GetTitle(), "branch": child.GetBranch(),
			"worktree_path": child.GetWorktreePath(), "status": "running", "async": true,
		})
	}
	g.setSessionRunStatus(child.GetId(), "running")
	execErr := g.cfg.Loop.Submit(ctx, child.GetId(), func(runCtx context.Context) error {
		return g.executeAgentTurn(runCtx, nil, child.GetId(), runID, cli, prompt, sendReq)
	})
	summary := g.collectThreadSummary(ctx, child.GetId(), execErr)
	return jsonCoordinatorResult(summary)
}

func (g *Gateway) collectThreadSummary(ctx context.Context, threadID string, execErr error) threadCompletionSummary {
	latest := g.sessionSnapshot(threadID)
	var title, branch, diffSummary string
	if latest != nil {
		title = latest.GetTitle()
		branch = latest.GetBranch()
		if wt := strings.TrimSpace(latest.GetWorktreePath()); wt != "" {
			diffSummary, _ = projects.CollectWorktreeDiff(ctx, wt, latest.GetBaseCommit())
		}
	}
	errStr := ""
	if execErr != nil {
		errStr = execErr.Error()
	}
	return threadCompletionSummary{
		ThreadID:    threadID,
		Title:       title,
		Branch:      branch,
		Status:      g.sessionStatus(threadID),
		DiffSummary: diffSummary,
		OutputTail:  g.lastSessionOutput(threadID),
		Error:       errStr,
	}
}

func (g *Gateway) launchAsyncThreadTurn(
	projectID, parentSessionID string,
	child *clefpb.Session,
	runID, cli, prompt string,
	sendReq *clefpb.SendPromptRequest,
) {
	g.setSessionRunStatus(child.GetId(), "running")
	g.asyncMu.Lock()
	g.pendingAsyncByParent[parentSessionID]++
	g.asyncMu.Unlock()

	g.asyncWG.Go(func() {
		runCtx := g.baseCtx
		execErr := g.cfg.Loop.Submit(runCtx, child.GetId(), func(turnCtx context.Context) error {
			return g.executeAgentTurn(turnCtx, nil, child.GetId(), runID, cli, prompt, sendReq)
		})
		summary := g.collectThreadSummary(runCtx, child.GetId(), execErr)
		if runCtx.Err() == nil && parentSessionID != "" {
			g.publishThreadCompletionNotice(parentSessionID, runID, cli, summary)
		}
		g.recordAsyncThreadCompletion(projectID, parentSessionID, summary)
	})
}

func (g *Gateway) publishThreadCompletionNotice(parentSessionID, runID, cli string, summary threadCompletionSummary) {
	diffText := fallbackStr(summary.DiffSummary, "no file changes")
	noticeText := fmt.Sprintf("Thread %q (%s) finished with status %s — %s.", summary.Title, summary.ThreadID, summary.Status, diffText)
	if summary.Error != "" {
		noticeText += " Error: " + summary.Error
	}
	scrubbed := g.scrubber.ScrubString(noticeText)
	blockID := "blk-notice-" + runID
	if g.cfg.Sessions != nil {
		if _, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID: parentSessionID, CLI: cli, Type: "thread.notice",
			BlockID: blockID, BlockKind: sessionlog.BlockNotice,
			Payload: map[string]string{"role": "system", "content": scrubbed, "threadId": summary.ThreadID},
		}); err != nil {
			slog.Debug("append thread notice failed", "sessionId", parentSessionID, "err", err)
		}
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, parentSessionID, &clefpb.StreamBlock{
		Id: blockID, SessionId: parentSessionID, Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM,
		Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE, ToolId: cli, Content: scrubbed, Streaming: false,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
}

func (g *Gateway) recordAsyncThreadCompletion(projectID, parentSessionID string, summary threadCompletionSummary) {
	g.asyncMu.Lock()
	g.completedAsyncBuf[parentSessionID] = append(g.completedAsyncBuf[parentSessionID], summary)
	remaining := max(g.pendingAsyncByParent[parentSessionID]-1, 0)
	var batch []threadCompletionSummary
	if remaining == 0 {
		delete(g.pendingAsyncByParent, parentSessionID)
		batch = g.completedAsyncBuf[parentSessionID]
		delete(g.completedAsyncBuf, parentSessionID)
	} else {
		g.pendingAsyncByParent[parentSessionID] = remaining
	}
	g.asyncMu.Unlock()

	if len(batch) > 0 && parentSessionID != "" && g.baseCtx.Err() == nil {
		g.submitCoordinatorBatchCallback(projectID, parentSessionID, batch)
	}
}

func (g *Gateway) submitCoordinatorBatchCallback(projectID, parentSessionID string, batch []threadCompletionSummary) {
	raw, err := json.Marshal(batch)
	if err != nil {
		slog.Debug("marshal coordinator batch summary failed", "err", err)
		return
	}
	parent := g.sessionSnapshot(parentSessionID)
	cli := "claude"
	if parent != nil {
		cli = fallbackStr(parent.GetToolId(), "claude")
	}
	runID := fmt.Sprintf("run-batch-%d", time.Now().UTC().UnixNano())
	prompt := fmt.Sprintf("All dispatched parallel worktree threads (%d) have finished. Review their results and diffs below, verify whether follow-up actions are needed, and summarize the outcome for the user:\n%s", len(batch), string(raw))
	sendReq := &clefpb.SendPromptRequest{
		SessionId: parentSessionID, ProjectId: projectID, ToolId: cli, Prompt: prompt,
	}
	g.asyncWG.Go(func() {
		if submitErr := g.cfg.Loop.Submit(g.baseCtx, parentSessionID, func(runCtx context.Context) error {
			return g.executeAgentTurnInternal(runCtx, nil, parentSessionID, runID, cli, prompt, sendReq, true)
		}); submitErr != nil {
			slog.Debug("submit coordinator batch callback ended", "sessionId", parentSessionID, "err", submitErr)
		}
	})
}

func (g *Gateway) coordListThreads(ctx context.Context, projectID string) (piruntime.ToolResult, error) {
	threads := g.collectSessionThreads(ctx, projectID)
	type threadView struct {
		ID           string `json:"id"`
		Title        string `json:"title"`
		CLI          string `json:"cli"`
		Branch       string `json:"branch"`
		WorktreePath string `json:"worktree_path"`
		WorktreeMode string `json:"worktree_mode"`
		Status       string `json:"status"`
		DiffSummary  string `json:"diff_summary"`
		DiffFiles    int32  `json:"diff_file_count"`
		Added        int32  `json:"added"`
		Deleted      int32  `json:"deleted"`
	}
	views := make([]threadView, 0, len(threads))
	for _, th := range threads {
		views = append(views, threadView{
			ID: th.GetId(), Title: th.GetTitle(), CLI: th.GetCli(), Branch: th.GetBranch(),
			WorktreePath: th.GetWorktreePath(), WorktreeMode: th.GetWorktreeMode(), Status: th.GetStatus(),
			DiffSummary: th.GetDiffSummary(), DiffFiles: th.GetDiffFileCount(), Added: th.GetAdded(), Deleted: th.GetDeleted(),
		})
	}
	return jsonCoordinatorResult(views)
}

func (g *Gateway) coordInspectThread(ctx context.Context, projectID string, rawInput json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ThreadID string `json:"thread_id"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	sess, err := g.requireProjectThread(projectID, in.ThreadID)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	var diffSummary string
	var diffFiles []projects.DiffFile
	if wt := strings.TrimSpace(sess.GetWorktreePath()); wt != "" {
		diffSummary, diffFiles = projects.CollectWorktreeDiff(ctx, wt, sess.GetBaseCommit())
	}
	return jsonCoordinatorResult(map[string]any{
		"thread_id":     sess.GetId(),
		"title":         sess.GetTitle(),
		"cli":           sess.GetToolId(),
		"branch":        sess.GetBranch(),
		"worktree_path": sess.GetWorktreePath(),
		"worktree_mode": sess.GetWorktreeMode(),
		"status":        g.sessionStatus(sess.GetId()),
		"diff_summary":  diffSummary,
		"diff_files":    diffFiles,
		"output_tail":   g.lastSessionOutput(sess.GetId()),
	})
}

func (g *Gateway) coordStopThread(projectID string, rawInput json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ThreadID string `json:"thread_id"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	sess, err := g.requireProjectThread(projectID, in.ThreadID)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	if g.cfg.Loop != nil {
		g.cfg.Loop.StopSession(sess.GetId())
	}
	g.setSessionRunStatus(sess.GetId(), "stopped")
	return jsonCoordinatorResult(map[string]any{
		"thread_id": sess.GetId(), "status": "stopped",
	})
}

func (g *Gateway) coordMergeThread(ctx context.Context, projectID string, rawInput json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ThreadID        string `json:"thread_id"`
		CommitMessage   string `json:"commit_message"`
		CleanupWorktree bool   `json:"cleanup_worktree"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	sess, err := g.requireProjectThread(projectID, in.ThreadID)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	res, err := g.mergeSessionInternal(ctx, &clefpb.MergeSessionRequest{
		SessionId:       sess.GetId(),
		CommitMessage:   in.CommitMessage,
		CleanupWorktree: in.CleanupWorktree,
	})
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonCoordinatorResult(map[string]any{
		"thread_id":      res.GetSessionId(),
		"merged":         res.GetMerged(),
		"target_branch":  res.GetTargetBranch(),
		"detail":         res.GetDetail(),
		"conflict_files": res.GetConflictFiles(),
	})
}

func jsonCoordinatorResult(payload any) (piruntime.ToolResult, error) {
	raw, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return piruntime.TextToolResult(string(raw), nil), nil
}
