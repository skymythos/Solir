package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"
	"unicode/utf8"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/piruntime"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const maxCoordinatorOutputTail = 4000

type threadCompletionSummary struct {
	ThreadID          string   `json:"thread_id"`
	WaveID            string   `json:"wave_id,omitempty"`
	Title             string   `json:"title"`
	Branch            string   `json:"branch"`
	Status            string   `json:"status"`
	DiffSummary       string   `json:"diff_summary"`
	ProducedArtifacts []string `json:"produced_artifacts,omitempty"`
	MemoryUpdated     bool     `json:"memory_updated,omitempty"`
	OutputTail        string   `json:"output_tail,omitempty"`
	Error             string   `json:"error,omitempty"`
}

type dispatchThreadInput struct {
	Title       string `json:"title"`
	Prompt      string `json:"prompt"`
	CLI         string `json:"cli"`
	UseWorktree *bool  `json:"use_worktree"`
	Wait        *bool  `json:"wait"`
	WakePolicy  string `json:"wake_policy"`
	WaveID      string `json:"wave_id"`
}

func coordinatorToolsList() []piruntime.ToolDef {
	base := []piruntime.ToolDef{
		{
			Name:        "project_dispatch_thread",
			Label:       "Dispatch Thread Session",
			Description: "Create a child thread session under this project and launch a background task asynchronously (non-blocking by default). Keep use_worktree=false (default) for read-only analysis, code review, investigation, research, or Q&A; set use_worktree=true ONLY when the thread will modify repository files, run file-mutating commands/tests, or needs isolated Git branch changes. When dispatched thread(s) complete, Solir automatically wakes the Main Coordinator with their status, diff summary, artifacts, and output summary. Do not sleep or poll.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"prompt"},
				"properties": map[string]any{
					"title":        map[string]any{"type": "string", "description": "Short descriptive title for the thread"},
					"prompt":       map[string]any{"type": "string", "description": "Task prompt to execute inside the thread"},
					"cli":          map[string]any{"type": "string", "description": "Optional CLI id (claude, codex, gemini, agy)"},
					"use_worktree": map[string]any{"type": "boolean", "description": "Create an isolated Git worktree branch (default false). Keep false for read-only analysis/review/research; set true ONLY when the task edits code or mutates repository files."},
					"wait":         map[string]any{"type": "boolean", "description": "Wait synchronously for thread completion before returning (default false; keep false so the coordinator responds immediately and is woken asynchronously on completion)"},
					"wake_policy":  map[string]any{"type": "string", "enum": []string{"all_done", "failure_or_all_done", "each_done"}, "description": "Async wakeup policy when wait=false (default all_done; use each_done to wake per thread or failure_or_all_done for fast failure escalation)"},
					"wave_id":      map[string]any{"type": "string", "description": "Optional wave identifier to group parallel async threads"},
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
			Description: "Squash-merge a completed (status=done) worktree thread back into the project's base repository. Requires user approval unless permission mode is AUTO.",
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
	base = append(base, projectKnowledgeToolsList()...)
	base = append(base, workspaceManagementToolsList()...)
	return append(base, a2uiCoordinatorToolDef())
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

func (g *Gateway) setSessionRunPreference(sessionID, toolID, model, effort string) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return
	}
	g.runStateMu.Lock()
	g.sessionRunPrefs[sid] = sessionRunPreference{
		ToolID: strings.TrimSpace(toolID),
		Model:  strings.TrimSpace(model),
		Effort: strings.TrimSpace(effort),
	}
	g.runStateMu.Unlock()
}

func (g *Gateway) sessionRunPreference(sessionID string) sessionRunPreference {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return sessionRunPreference{}
	}
	g.runStateMu.RLock()
	pref := g.sessionRunPrefs[sid]
	g.runStateMu.RUnlock()
	return pref
}

func truncateOutputTail(raw string, maxLen int) string {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) <= maxLen {
		return trimmed
	}
	start := len(trimmed) - maxLen
	for start < len(trimmed) && !utf8.RuneStart(trimmed[start]) {
		start++
	}
	return "..." + trimmed[start:]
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
		return errors.New("coordinator session_id is required")
	}
	sess := g.sessionSnapshot(trimmedSID)
	if sess == nil {
		return fmt.Errorf("unknown session %q", trimmedSID)
	}
	if isWorkspaceManagementTool(toolName) {
		return authorizeWorkspaceScopedTool(sess, projectID, toolName)
	}
	if toolName == "ui_render_surface" {
		return authorizeRenderSurfaceScope(sess, projectID)
	}
	if sess.GetProjectId() == "" || sess.GetProjectId() != projectID {
		return fmt.Errorf("session %q does not belong to project %q", trimmedSID, projectID)
	}
	if g.ProjectDir(projectID) == "" {
		return fmt.Errorf("unknown or unconfigured project %q", projectID)
	}
	switch toolName {
	case "project_dispatch_thread", "project_list_threads", "project_inspect_thread", "project_stop_thread", "project_merge_thread":
		if !isProjectMainChatSession(sess) {
			return fmt.Errorf("tool %q is restricted to project main coordinator sessions", toolName)
		}
	}
	return nil
}

func authorizeWorkspaceScopedTool(sess *clefpb.Session, projectID, toolName string) error {
	if isGeneralChatSession(sess) {
		if projectID != workspaceScopeProjectID {
			return fmt.Errorf("general session %q must use workspace scope", sess.GetId())
		}
		return nil
	}
	if isProjectMainChatSession(sess) {
		if projectID != sess.GetProjectId() {
			return fmt.Errorf("session %q does not belong to project %q", sess.GetId(), projectID)
		}
		return nil
	}
	return fmt.Errorf("tool %q is not available in child thread sessions", toolName)
}

func authorizeRenderSurfaceScope(sess *clefpb.Session, projectID string) error {
	if isGeneralChatSession(sess) {
		if projectID != workspaceScopeProjectID {
			return fmt.Errorf("general session %q must use workspace scope", sess.GetId())
		}
		return nil
	}
	if sess.GetProjectId() == "" || sess.GetProjectId() != projectID {
		return fmt.Errorf("session %q does not belong to project %q", sess.GetId(), projectID)
	}
	return nil
}

func (g *Gateway) executeCoordinatorTool(
	ctx context.Context,
	projectID, parentSessionID, name string,
	rawInput json.RawMessage,
) (piruntime.ToolResult, error) {
	if err := g.authorizeCoordinatorSessionScope(projectID, parentSessionID, name); err != nil {
		return piruntime.ToolResult{}, err
	}
	if res, handled, err := g.executeWorkspaceManagementTool(ctx, projectID, name, rawInput); handled {
		return res, err
	}
	if name == "ui_render_surface" {
		return g.coordRenderA2uiSurface(parentSessionID, rawInput)
	}
	if projectID == "" || g.ProjectDir(projectID) == "" {
		return piruntime.ToolResult{}, fmt.Errorf("unknown or unconfigured project %q", projectID)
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
	case "ui_render_surface":
		res, err := g.coordRenderA2uiSurface(parentSessionID, rawInput)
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
		return g.coordMergeThread(ctx, projectID, parentSessionID, rawInput)
	default:
		return piruntime.ToolResult{}, fmt.Errorf("unknown coordinator tool %q", name)
	}
}

func (g *Gateway) resolveDispatchCLI(projectID, parentSessionID, requestedCLI string) (string, *clefpb.Project) {
	cli := strings.TrimSpace(requestedCLI)
	if cli == "" {
		cli = g.sessionRunPreference(parentSessionID).ToolID
	}
	if cli == "" {
		if parent := g.sessionSnapshot(parentSessionID); parent != nil {
			cli = parent.GetToolId()
		}
	}
	proj := g.projectSnapshot(projectID)
	if cli == "" && proj != nil {
		cli = proj.GetCoordinatorTool()
	}
	return fallbackStr(cli, "claude"), proj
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
	cli, proj := g.resolveDispatchCLI(projectID, parentSessionID, in.CLI)

	useWorktree = false
	if in.UseWorktree != nil && *in.UseWorktree && proj != nil && proj.GetIsGitRepo() {
		useWorktree = true
	}
	wait = false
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
	if !wait {
		if capErr := g.validateWaveDispatchCapacity(parentSessionID, in.WaveID, in.WakePolicy); capErr != nil {
			return piruntime.ToolResult{}, capErr
		}
	}
	child, err := g.createSessionInternal(ctx, &clefpb.CreateSessionRequest{
		Title: title, ProjectId: projectID, ParentSessionId: parentSessionID, ToolId: cli, UseWorktree: useWorktree,
	})
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	runID := fmt.Sprintf("run-%d", time.Now().UTC().UnixNano())
	g.recordDispatchedUserPrompt(child.GetId(), runID, cli, prompt)
	parentPref := g.sessionRunPreference(parentSessionID)
	var childModel, childEffort string
	if parentPref.ToolID == "" || strings.EqualFold(cli, parentPref.ToolID) {
		childModel = parentPref.Model
		childEffort = parentPref.Effort
	}
	sendReq := &clefpb.SendPromptRequest{
		SessionId: child.GetId(), ProjectId: projectID, ToolId: cli, Prompt: prompt, Model: childModel, Effort: childEffort,
	}
	if !wait {
		waveID := g.launchAsyncThreadTurn(projectID, parentSessionID, child, runID, cli, prompt, sendReq, in.WaveID, in.WakePolicy)
		return jsonCoordinatorResult(map[string]any{
			"thread_id": child.GetId(), "wave_id": waveID, "title": child.GetTitle(), "branch": child.GetBranch(),
			"worktree_path": child.GetWorktreePath(), "worktree_mode": child.GetWorktreeMode(),
			"status": "running", "async": true, "auto_wakeup": true,
			"next_step": "Thread is running asynchronously in the background. Immediately tell the user which thread was dispatched using a clickable link [<title>](solir://thread/<thread_id>) with its running status (and branch if a worktree was created), then end your turn without sleeping or polling; Solir will automatically wake you with a completion summary when it finishes.",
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
		if g.sessionStatus(threadID) != "failed" {
			g.setSessionRunStatus(threadID, "failed")
		}
	}
	artifacts, memUpdated := g.snapshotSessionKnowledgeActivity(threadID)
	return threadCompletionSummary{
		ThreadID:          threadID,
		Title:             title,
		Branch:            branch,
		Status:            g.sessionStatus(threadID),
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
	runID, cli, prompt string,
	sendReq *clefpb.SendPromptRequest,
	requestedWaveID, requestedWakePolicy string,
) string {
	g.setSessionRunStatus(child.GetId(), "running")
	waveID := g.registerAsyncThreadInWave(projectID, parentSessionID, child.GetId(), requestedWaveID, requestedWakePolicy)

	g.asyncWG.Go(func() {
		runCtx := g.baseCtx
		execErr := g.cfg.Loop.Submit(runCtx, child.GetId(), func(turnCtx context.Context) error {
			return g.executeAgentTurn(turnCtx, nil, child.GetId(), runID, cli, prompt, sendReq)
		})
		summary := g.collectThreadSummary(runCtx, child.GetId(), execErr)
		summary.WaveID = waveID
		if runCtx.Err() == nil && parentSessionID != "" {
			g.publishThreadCompletionNotice(parentSessionID, runID, cli, summary)
		}
		g.completeAsyncThreadInWave(projectID, parentSessionID, waveID, summary)
	})
	return waveID
}

func (g *Gateway) publishThreadCompletionNotice(parentSessionID, runID, cli string, summary threadCompletionSummary) {
	noticeText := fmt.Sprintf("Thread %q (%s) finished with status %s.", summary.Title, summary.ThreadID, summary.Status)
	if summary.Branch != "" || summary.DiffSummary != "" {
		diffText := fallbackStr(summary.DiffSummary, "no file changes")
		noticeText = fmt.Sprintf("Thread %q (%s) finished with status %s — %s.", summary.Title, summary.ThreadID, summary.Status, diffText)
	}
	if summary.Error != "" {
		noticeText += " Error: " + summary.Error
	}
	isErr := summary.Status == "failed" || summary.Error != ""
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

func (g *Gateway) authorizeCoordinatorMerge(
	ctx context.Context,
	projectID, parentSessionID string,
	sess *clefpb.Session,
	diffSummary string,
) error {
	if g.currentPermissionMode() == clefpb.PermissionMode_PERMISSION_MODE_AUTO {
		return nil
	}
	summaryText := fallbackStr(diffSummary, "no file changes")
	reply, _, err := g.RequestApproval(ctx, nil, &clefpb.ApprovalRequest{
		ApprovalId:              fmt.Sprintf("ap-merge-%s-%d", sess.GetId(), time.Now().UTC().UnixNano()),
		RunId:                   "coord-merge-" + sess.GetId(),
		SessionId:               parentSessionID,
		ProjectId:               projectID,
		Kind:                    clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:               clefpb.RiskLevel_RISK_LEVEL_HIGH,
		TargetResource:          sess.GetBranch(),
		ImpactScope:             fmt.Sprintf("Merge thread %q (%s) into project repository (%s)", sess.GetTitle(), sess.GetBranch(), summaryText),
		AllowRememberForProject: false,
	})
	if err != nil {
		return fmt.Errorf("merge approval rejected: %w", err)
	}
	if reply.GetGrantScope() == clefpb.GrantScope_GRANT_SCOPE_DENY {
		return errors.New("merge approval rejected")
	}
	return nil
}

func (g *Gateway) coordMergeThread(ctx context.Context, projectID, parentSessionID string, rawInput json.RawMessage) (piruntime.ToolResult, error) {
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
	if sess.GetWorktreeMode() != "worktree" || strings.TrimSpace(sess.GetWorktreePath()) == "" {
		return piruntime.ToolResult{}, fmt.Errorf("session %q is not an isolated worktree thread", sess.GetId())
	}
	if status := g.sessionStatus(sess.GetId()); status != "done" {
		return piruntime.ToolResult{}, fmt.Errorf("cannot merge thread %q with status %q; only completed threads can be merged", sess.GetId(), status)
	}
	diffSummary, _ := projects.CollectWorktreeDiff(ctx, sess.GetWorktreePath(), sess.GetBaseCommit())
	if apErr := g.authorizeCoordinatorMerge(ctx, projectID, parentSessionID, sess, diffSummary); apErr != nil {
		return piruntime.ToolResult{}, apErr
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
