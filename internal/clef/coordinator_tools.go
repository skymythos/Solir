package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/piruntime"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const maxCoordinatorOutputTail = 4000

type threadCompletionSummary struct {
	ThreadID          string   `json:"thread_id"`
	WaveID            string   `json:"wave_id,omitempty"`
	Title             string   `json:"title"`
	CLI               string   `json:"cli,omitempty"`
	Model             string   `json:"model,omitempty"`
	Effort            string   `json:"effort,omitempty"`
	Branch            string   `json:"branch"`
	Status            string   `json:"status"`
	DiffSummary       string   `json:"diff_summary"`
	ProducedArtifacts []string `json:"produced_artifacts,omitempty"`
	MemoryUpdated     bool     `json:"memory_updated,omitempty"`
	OutputTail        string   `json:"output_tail,omitempty"`
	Error             string   `json:"error,omitempty"`
}

type dispatchThreadInput struct {
	ThreadID    string `json:"thread_id"`
	Title       string `json:"title"`
	Prompt      string `json:"prompt"`
	CLI         string `json:"cli"`
	Model       string `json:"model"`
	Effort      string `json:"effort"`
	UseWorktree *bool  `json:"use_worktree"`
	Wait        *bool  `json:"wait"`
	WakePolicy  string `json:"wake_policy"`
	WaveID      string `json:"wave_id"`
}

type parsedDispatchThread struct {
	threadID             string
	title                string
	prompt               string
	cli                  string
	model                string
	effort               string
	useWorktreeRequested bool
	wait                 bool
	wakePolicy           string
	waveID               string
}

func coordinatorToolsList() []piruntime.ToolDef {
	base := []piruntime.ToolDef{
		{
			Name:        "project_dispatch_thread",
			Label:       "Dispatch Thread Session",
			Description: "Create a child thread session (or continue an existing thread when thread_id is provided) under this project and launch a task asynchronously (non-blocking by default). Proactively dispatch without waiting for the user to mention \"thread\" whenever a task needs multi-file/repo-wide analysis, architecture explanation, code review, or deep investigation (use_worktree=false), as well as ALL code edits, refactors, or file-mutating tests/builds (use_worktree=true, since Main Chat is a read-only router). When a follow-up request shares the same topic, goal, or worktree as an existing compatible thread, pass its thread_id to continue in the same thread instead of spawning a duplicate. Child threads do NOT need to use the main chat's CLI or model: adaptively choose cli, model, and effort based on task complexity and capabilities across installed CLIs (claude, codex, qwen, agy, gemini, etc.). Keep use_worktree=false (default) for read-only analysis, code review, investigation, research, or Q&A; set use_worktree=true ONLY when the thread will modify repository files, run file-mutating commands/tests, or needs isolated Git branch changes. When dispatched thread(s) complete, Solir automatically wakes the Main Coordinator with their status, diff summary, artifacts, and output summary. Do not sleep or poll.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"prompt"},
				"properties": map[string]any{
					"thread_id":    map[string]any{"type": "string", "description": "Optional existing child thread session ID to route a follow-up prompt back into the same thread/worktree instead of creating a new thread. Pass this whenever a request continues, refines, debugs, or builds on an existing thread with the same goal."},
					"title":        map[string]any{"type": "string", "description": "Short descriptive title for the thread"},
					"prompt":       map[string]any{"type": "string", "description": "Task prompt to execute inside the thread"},
					"cli":          map[string]any{"type": "string", "description": "Optional target CLI id (claude, codex, qwen, agy, gemini, opencode, grok, pi, or auto/omit to infer from model or inherit main chat)"},
					"model":        map[string]any{"type": "string", "description": "Optional model id for the target CLI (omit or auto to use the target CLI default model, or inherit when using the same CLI as main chat)"},
					"effort":       map[string]any{"type": "string", "description": "Optional reasoning effort level supported by the target CLI/model (e.g. low, medium, high, xhigh, max)"},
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
	base = append(base, projectSecurityToolsList()...)
	base = append(base, projectKnowledgeToolsList()...)
	base = append(base, workspaceManagementToolsList()...)
	return append(base, a2uiCoordinatorToolDef())
}

func projectSecurityToolsList() []piruntime.ToolDef {
	return []piruntime.ToolDef{
		{
			Name:        "project_pty_list",
			Label:       "List Sandboxed Project PTYs",
			Description: "List active sandboxed PTY sessions scoped to this project. Host shell terminals are never exposed.",
			Parameters:  map[string]any{"type": "object", "properties": map[string]any{}},
		},
		{
			Name:        "project_pty_write_stdin",
			Label:       "Write Stdin to Sandboxed PTY",
			Description: "Write input bytes into a project-scoped sandboxed PTY session after passing policy checks and interactive critical approval.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"pty_session_id", "input"},
				"properties": map[string]any{
					"pty_session_id": map[string]any{"type": "string", "description": "Target sandboxed PTY session ID belonging to this project"},
					"input":          map[string]any{"type": "string", "description": "UTF-8 stdin text to write into the sandboxed PTY"},
				},
			},
		},
		{
			Name:        "tool_relay_request_grant",
			Label:       "Request Ephemeral ToolRelay Grant",
			Description: "Issue a short-lived ToolRelay grant for an upstream HTTPS target so solird injects the referenced secret server-side without exposing raw credentials to the agent.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"target_url", "secret_key_ref"},
				"properties": map[string]any{
					"target_url":          map[string]any{"type": "string", "description": "Upstream public http/https base URL"},
					"secret_key_ref":      map[string]any{"type": "string", "description": "Secret key reference name stored in solird runtime secrets"},
					"header_name":         map[string]any{"type": "string", "description": "HTTP header name to inject server-side (default Authorization)"},
					"secret_value_prefix": map[string]any{"type": "string", "description": "Optional header value prefix such as 'Bearer '"},
					"allowed_methods":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Optional allowlisted HTTP methods"},
					"ttl_seconds":         map[string]any{"type": "integer", "description": "Optional grant lifetime in seconds (capped at 3600)"},
				},
			},
		},
	}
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
	if toolName == "ui_render_surface" || toolName == "tool_relay_request_grant" {
		return authorizeRenderSurfaceScope(sess, projectID)
	}
	if g.isActivePluginTool(toolName) {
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
	hookProjectID := projectID
	if hookProjectID == workspaceScopeProjectID {
		hookProjectID = ""
	}
	if blocked, reason := g.dispatchHook(ctx, hookProjectID, parentSessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE, name, map[string]any{
		"toolName": name,
		"input":    string(rawInput),
	}); blocked {
		return piruntime.ToolResult{}, hookBlockedError(reason)
	}
	res, err := g.dispatchCoordinatorToolBody(ctx, projectID, parentSessionID, name, rawInput)
	errStr := ""
	if err != nil {
		errStr = err.Error()
	}
	g.dispatchHook(context.WithoutCancel(ctx), hookProjectID, parentSessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_POST_TOOL_USE, name, map[string]any{
		"toolName": name,
		"isError":  err != nil,
		"error":    errStr,
	})
	return res, err
}

func (g *Gateway) dispatchCoordinatorToolBody(
	ctx context.Context,
	projectID, parentSessionID, name string,
	rawInput json.RawMessage,
) (piruntime.ToolResult, error) {
	if res, handled, err := g.executeWorkspaceManagementTool(ctx, projectID, name, rawInput); handled {
		return res, err
	}
	if name == "ui_render_surface" {
		return g.coordRenderA2uiSurface(parentSessionID, rawInput)
	}
	if res, handled, err := g.executePluginCoordinatorTool(ctx, projectID, parentSessionID, name, rawInput); handled {
		return res, err
	}
	if name == "tool_relay_request_grant" {
		return g.coordToolRelayRequestGrant(ctx, projectID, parentSessionID, rawInput)
	}
	if projectID == "" || g.ProjectDir(projectID) == "" {
		return piruntime.ToolResult{}, fmt.Errorf("unknown or unconfigured project %q", projectID)
	}
	if res, handled, err := g.executeKnowledgeCoordinatorTool(projectID, parentSessionID, name, rawInput); handled {
		return res, err
	}
	if res, handled, err := g.executeProjectPTYCoordinatorTool(ctx, projectID, name, rawInput); handled {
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

func normalizeOptionalDispatchField(raw string, lower bool) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.EqualFold(trimmed, "auto") || strings.EqualFold(trimmed, "default") {
		return ""
	}
	if lower {
		return strings.ToLower(trimmed)
	}
	return trimmed
}

func parseDispatchThreadInput(rawInput json.RawMessage) (parsedDispatchThread, error) {
	var in dispatchThreadInput
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return parsedDispatchThread{}, fmt.Errorf("invalid dispatch input: %w", err)
	}
	prompt := strings.TrimSpace(in.Prompt)
	if prompt == "" {
		return parsedDispatchThread{}, errors.New("prompt is required")
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		title = "Thread Task"
	}
	cli := strings.ToLower(strings.TrimSpace(in.CLI))
	if cli == "auto" {
		cli = ""
	}
	return parsedDispatchThread{
		threadID:             strings.TrimSpace(in.ThreadID),
		title:                title,
		prompt:               prompt,
		cli:                  cli,
		model:                normalizeOptionalDispatchField(in.Model, false),
		effort:               normalizeOptionalDispatchField(in.Effort, true),
		useWorktreeRequested: in.UseWorktree != nil && *in.UseWorktree,
		wait:                 in.Wait != nil && *in.Wait,
		wakePolicy:           strings.TrimSpace(in.WakePolicy),
		waveID:               strings.TrimSpace(in.WaveID),
	}, nil
}

func (g *Gateway) runtimeCLIs() []*clefpb.CliRuntimeInfo {
	rawTools, _ := g.snapshotBootstrapTools()
	return g.buildBootstrapCLIs(rawTools)
}

func findCLIRuntimeInfo(clis []*clefpb.CliRuntimeInfo, cliID string) *clefpb.CliRuntimeInfo {
	for _, c := range clis {
		if strings.EqualFold(c.GetId(), cliID) {
			return c
		}
	}
	return nil
}

func cliSupportsModel(c *clefpb.CliRuntimeInfo, model string) bool {
	if c == nil || model == "" {
		return false
	}
	if strings.EqualFold(c.GetDefaultModel(), model) {
		return true
	}
	for _, candidate := range c.GetModels() {
		if strings.EqualFold(candidate, model) {
			return true
		}
	}
	return false
}

func inferCLIForModel(clis []*clefpb.CliRuntimeInfo, parentCLI, model string) string {
	if parentInfo := findCLIRuntimeInfo(clis, parentCLI); cliSupportsModel(parentInfo, model) {
		return parentCLI
	}
	for _, c := range clis {
		if c.GetFound() && c.GetEnabled() && cliSupportsModel(c, model) {
			return c.GetId()
		}
	}
	for _, c := range clis {
		if cliSupportsModel(c, model) {
			return c.GetId()
		}
	}
	return parentCLI
}

func sanitizeEffortForCLI(info *clefpb.CliRuntimeInfo, model, effort string) string {
	if effort == "" || info == nil {
		return effort
	}
	activeModel := fallbackStr(model, info.GetDefaultModel())
	if lvlList, ok := info.GetModelEffortLevels()[activeModel]; ok {
		if slices.Contains(lvlList.GetLevels(), effort) {
			return effort
		}
		return ""
	}
	if len(info.GetEffortLevels()) > 0 && !slices.Contains(info.GetEffortLevels(), effort) {
		return ""
	}
	return effort
}

func (g *Gateway) validateRequestedDispatchCLI(clis []*clefpb.CliRuntimeInfo, cli string) error {
	if g.toolExecHook != nil {
		return nil
	}
	var installedIDs []string
	targetInstalled := false
	for _, c := range clis {
		if !c.GetFound() || !c.GetEnabled() {
			continue
		}
		installedIDs = append(installedIDs, c.GetId())
		if strings.EqualFold(c.GetId(), cli) {
			targetInstalled = true
		}
	}
	if len(installedIDs) == 0 || targetInstalled || g.resolveToolBinary(cli) != "" {
		return nil
	}
	return fmt.Errorf("CLI %q is not installed; available CLIs: %s", cli, strings.Join(installedIDs, ", "))
}

func (g *Gateway) resolveParentDispatchContext(projectID, parentSessionID string) (parentCLI, parentModel, parentEffort string, proj *clefpb.Project) {
	parentPref := g.sessionRunPreference(parentSessionID)
	parentSess := g.sessionSnapshot(parentSessionID)
	proj = g.projectSnapshot(projectID)

	parentCLI = strings.ToLower(strings.TrimSpace(parentPref.ToolID))
	if parentCLI == "" && parentSess != nil {
		parentCLI = strings.ToLower(strings.TrimSpace(parentSess.GetToolId()))
	}
	if parentCLI == "" && proj != nil {
		parentCLI = strings.ToLower(strings.TrimSpace(proj.GetCoordinatorTool()))
	}
	parentCLI = fallbackStr(parentCLI, "claude")

	parentModel = strings.TrimSpace(parentPref.Model)
	if parentModel == "" && parentSess != nil {
		parentModel = strings.TrimSpace(parentSess.GetModel())
	}
	parentEffort = strings.ToLower(strings.TrimSpace(parentPref.Effort))
	if parentEffort == "" && parentSess != nil {
		parentEffort = strings.ToLower(strings.TrimSpace(parentSess.GetEffort()))
	}
	return parentCLI, parentModel, parentEffort, proj
}

func resolveChildModelAndEffort(
	targetInfo *clefpb.CliRuntimeInfo,
	sameCLI bool,
	parentModel, parentEffort, requestedModel, requestedEffort string,
) (string, string) {
	if requestedModel != "" {
		if requestedEffort != "" {
			return requestedModel, sanitizeEffortForCLI(targetInfo, requestedModel, requestedEffort)
		}
		if sameCLI && strings.EqualFold(requestedModel, parentModel) {
			return requestedModel, sanitizeEffortForCLI(targetInfo, requestedModel, parentEffort)
		}
		return requestedModel, ""
	}
	if !sameCLI {
		return "", sanitizeEffortForCLI(targetInfo, "", requestedEffort)
	}
	if requestedEffort != "" {
		return parentModel, sanitizeEffortForCLI(targetInfo, parentModel, requestedEffort)
	}
	return parentModel, parentEffort
}

func (g *Gateway) resolveDispatchTarget(
	projectID, parentSessionID string,
	parsed parsedDispatchThread,
) (cli, model, effort string, proj *clefpb.Project, err error) {
	parentCLI, parentModel, parentEffort, proj := g.resolveParentDispatchContext(projectID, parentSessionID)
	clis := g.runtimeCLIs()

	cli = parsed.cli
	switch {
	case cli != "":
		if err := g.validateRequestedDispatchCLI(clis, cli); err != nil {
			return "", "", "", nil, err
		}
	case parsed.model != "":
		cli = inferCLIForModel(clis, parentCLI, parsed.model)
	default:
		cli = parentCLI
	}

	targetInfo := findCLIRuntimeInfo(clis, cli)
	sameCLI := strings.EqualFold(cli, parentCLI)
	model, effort = resolveChildModelAndEffort(targetInfo, sameCLI, parentModel, parentEffort, parsed.model, parsed.effort)
	return cli, model, effort, proj, nil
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

func (g *Gateway) resolveContinueThreadBase(child *clefpb.Session, projectID, parentSessionID string) (string, string, string) {
	pref := g.sessionRunPreference(child.GetId())
	baseCLI := strings.ToLower(strings.TrimSpace(pref.ToolID))
	if baseCLI == "" {
		baseCLI = strings.ToLower(strings.TrimSpace(child.GetToolId()))
	}
	if baseCLI == "" {
		parentCLI, _, _, _ := g.resolveParentDispatchContext(projectID, parentSessionID)
		baseCLI = parentCLI
	}
	baseModel := fallbackStr(pref.Model, child.GetModel())
	baseEffort := strings.ToLower(fallbackStr(pref.Effort, child.GetEffort()))
	return baseCLI, baseModel, baseEffort
}

func (g *Gateway) resolveContinueThreadTarget(
	child *clefpb.Session,
	projectID, parentSessionID string,
	parsed parsedDispatchThread,
) (cli, model, effort string, err error) {
	baseCLI, baseModel, baseEffort := g.resolveContinueThreadBase(child, projectID, parentSessionID)
	clis := g.runtimeCLIs()

	cli = parsed.cli
	switch {
	case cli != "":
		if err := g.validateRequestedDispatchCLI(clis, cli); err != nil {
			return "", "", "", err
		}
	case parsed.model != "":
		cli = inferCLIForModel(clis, baseCLI, parsed.model)
	default:
		cli = baseCLI
	}

	targetInfo := findCLIRuntimeInfo(clis, cli)
	sameCLI := strings.EqualFold(cli, baseCLI)
	model, effort = resolveChildModelAndEffort(targetInfo, sameCLI, baseModel, baseEffort, parsed.model, parsed.effort)
	return cli, model, effort, nil
}

func (g *Gateway) validateReuseThreadEligibility(projectID string, child *clefpb.Session, parsed parsedDispatchThread) error {
	if isProjectMainChatSession(child) {
		return errors.New("cannot dispatch follow-up into project main coordinator session")
	}
	if child.GetArchived() {
		return fmt.Errorf("cannot dispatch follow-up into archived thread %q", child.GetId())
	}
	proj := g.projectSnapshot(projectID)
	if parsed.useWorktreeRequested && proj != nil && proj.GetIsGitRepo() && child.GetWorktreeMode() != "worktree" {
		return fmt.Errorf("cannot run code-mutating worktree task in read-only thread %q; omit thread_id with use_worktree=true to start an isolated worktree thread", child.GetId())
	}
	return nil
}

func (g *Gateway) resolveOrCreateDispatchThread(
	ctx context.Context,
	projectID, parentSessionID string,
	parsed parsedDispatchThread,
) (child *clefpb.Session, cli, model, effort string, reused bool, err error) {
	if parsed.threadID != "" {
		child, err = g.requireProjectThread(projectID, parsed.threadID)
		if err != nil {
			return nil, "", "", "", false, err
		}
		if err = g.validateReuseThreadEligibility(projectID, child, parsed); err != nil {
			return nil, "", "", "", false, err
		}
		cli, model, effort, err = g.resolveContinueThreadTarget(child, projectID, parentSessionID, parsed)
		if err != nil {
			return nil, "", "", "", false, err
		}
		return child, cli, model, effort, true, nil
	}

	var proj *clefpb.Project
	cli, model, effort, proj, err = g.resolveDispatchTarget(projectID, parentSessionID, parsed)
	if err != nil {
		return nil, "", "", "", false, err
	}
	useWorktree := parsed.useWorktreeRequested && proj != nil && proj.GetIsGitRepo()
	child, err = g.createSessionInternal(ctx, &clefpb.CreateSessionRequest{
		Title: parsed.title, ProjectId: projectID, ParentSessionId: parentSessionID, ToolId: cli, Model: model, Effort: effort, UseWorktree: useWorktree,
	})
	if err != nil {
		return nil, "", "", "", false, err
	}
	return child, cli, model, effort, false, nil
}

func (g *Gateway) coordDispatchThread(
	ctx context.Context,
	projectID, parentSessionID string,
	rawInput json.RawMessage,
) (piruntime.ToolResult, error) {
	parsed, err := parseDispatchThreadInput(rawInput)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	if !parsed.wait {
		if capErr := g.validateWaveDispatchCapacity(parentSessionID, parsed.waveID, parsed.wakePolicy); capErr != nil {
			return piruntime.ToolResult{}, capErr
		}
	}
	child, cli, childModel, childEffort, reused, err := g.resolveOrCreateDispatchThread(ctx, projectID, parentSessionID, parsed)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	if reused {
		g.syncSessionRuntimeSelection(child.GetId(), cli, childModel, childEffort)
	}
	runID := fmt.Sprintf("run-%d", time.Now().UTC().UnixNano())
	g.recordDispatchedUserPrompt(child.GetId(), runID, cli, parsed.prompt)
	g.setSessionRunPreference(child.GetId(), cli, childModel, childEffort)
	sendReq := &clefpb.SendPromptRequest{
		SessionId: child.GetId(), ProjectId: projectID, ToolId: cli, Prompt: parsed.prompt, Model: childModel, Effort: childEffort,
	}
	if !parsed.wait {
		waveID := g.launchAsyncThreadTurn(projectID, parentSessionID, child, runID, cli, parsed.prompt, sendReq, parsed.waveID, parsed.wakePolicy)
		nextStep := "Thread is running asynchronously in the background. Immediately tell the user which thread was dispatched using a clickable link [<title>](solir://thread/<thread_id>) with its running status (and branch if a worktree was created), then end your turn without sleeping or polling; Solir will automatically wake you with a completion summary when it finishes."
		if reused {
			nextStep = "Follow-up prompt was routed back into the existing thread asynchronously in the background. Immediately tell the user which existing thread is continuing using a clickable link [<title>](solir://thread/<thread_id>) with its running status (and branch if a worktree is attached), then end your turn without sleeping or polling; Solir will automatically wake you with a completion summary when it finishes."
		}
		return jsonCoordinatorResult(map[string]any{
			"thread_id": child.GetId(), "wave_id": waveID, "title": child.GetTitle(), "cli": cli, "model": childModel, "effort": childEffort,
			"branch": child.GetBranch(), "worktree_path": child.GetWorktreePath(), "worktree_mode": child.GetWorktreeMode(),
			"reused": reused, "status": "running", "async": true, "auto_wakeup": true,
			"next_step": nextStep,
		})
	}
	g.setSessionRunStatus(child.GetId(), "running")
	startedAtMs := time.Now().UTC().UnixMilli()
	g.recordThreadSubagentStart(parentSessionID, child, cli, parsed.prompt, startedAtMs)
	g.dispatchHook(ctx, projectID, parentSessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_START, cli, map[string]any{
		"childSessionId": child.GetId(),
		"title":          child.GetTitle(),
		"cli":            cli,
		"model":          childModel,
		"reused":         reused,
		"async":          false,
	})
	execErr := g.cfg.Loop.Submit(ctx, child.GetId(), func(runCtx context.Context) error {
		return g.executeAgentTurn(runCtx, nil, child.GetId(), runID, cli, parsed.prompt, sendReq)
	})
	summary := g.collectThreadSummary(ctx, child.GetId(), execErr)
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

func (g *Gateway) collectThreadSummary(ctx context.Context, threadID string, execErr error) threadCompletionSummary {
	latest := g.sessionSnapshot(threadID)
	var title, cli, model, effort, branch, diffSummary string
	if latest != nil {
		title = latest.GetTitle()
		cli = latest.GetToolId()
		model = latest.GetModel()
		effort = latest.GetEffort()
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
		CLI:               cli,
		Model:             model,
		Effort:            effort,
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
	startedAtMs := time.Now().UTC().UnixMilli()
	g.recordThreadSubagentStart(parentSessionID, child, cli, prompt, startedAtMs)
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
			return g.executeAgentTurn(turnCtx, nil, child.GetId(), runID, cli, prompt, sendReq)
		})
		summary := g.collectThreadSummary(runCtx, child.GetId(), execErr)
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
		Model        string `json:"model,omitempty"`
		Effort       string `json:"effort,omitempty"`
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
			ID: th.GetId(), Title: th.GetTitle(), CLI: th.GetCli(), Model: th.GetModel(), Effort: th.GetEffort(), Branch: th.GetBranch(),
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
		"model":         sess.GetModel(),
		"effort":        sess.GetEffort(),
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
	if parentID := strings.TrimSpace(sess.GetParentSessionId()); parentID != "" {
		g.upsertAndPublishSubagent(&clefpb.SubagentActivity{
			Id:              sess.GetId(),
			ParentSessionId: parentID,
			ChildSessionId:  sess.GetId(),
			Role:            fallbackStr(sess.GetTitle(), "thread"),
			ToolId:          sess.GetToolId(),
			Model:           sess.GetModel(),
			Status:          clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED,
			Summary:         "Stopped by coordinator",
			Output:          g.scrubber.ScrubString(g.lastSessionOutput(sess.GetId())),
			UpdatedAt:       time.Now().UTC().Format(time.RFC3339),
		})
	}
	return jsonCoordinatorResult(map[string]any{
		"thread_id": sess.GetId(), "status": "stopped",
	})
}

func (g *Gateway) recordThreadSubagentStart(
	parentSessionID string,
	child *clefpb.Session,
	cli, prompt string,
	startedAtMs int64,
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
		Summary:         summarizePromptTitle(scrubbedPrompt),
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
	summaryText := g.scrubber.ScrubString(fallbackStr(summary.DiffSummary, fallbackStr(summary.Error, summarizePromptTitle(summary.OutputTail))))
	g.upsertAndPublishSubagent(&clefpb.SubagentActivity{
		Id:              child.GetId(),
		ParentSessionId: parentSessionID,
		ChildSessionId:  child.GetId(),
		Role:            fallbackStr(summary.Title, fallbackStr(child.GetTitle(), "thread")),
		ToolId:          fallbackStr(cli, child.GetToolId()),
		Model:           fallbackStr(summary.Model, child.GetModel()),
		Status:          status,
		Summary:         summaryText,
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
	case "failed", "error":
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

func (g *Gateway) executeProjectPTYCoordinatorTool(
	ctx context.Context,
	projectID, name string,
	rawInput json.RawMessage,
) (piruntime.ToolResult, bool, error) {
	switch name {
	case "project_pty_list":
		res, err := g.coordProjectPTYList(projectID)
		return res, true, err
	case "project_pty_write_stdin":
		res, err := g.coordProjectPTYWriteStdin(ctx, projectID, rawInput)
		return res, true, err
	default:
		return piruntime.ToolResult{}, false, nil
	}
}

func (g *Gateway) coordProjectPTYList(projectID string) (piruntime.ToolResult, error) {
	type ptyView struct {
		SessionID   string `json:"session_id"`
		ProjectID   string `json:"project_id"`
		Cwd         string `json:"cwd"`
		Profile     string `json:"profile"`
		Cols        uint16 `json:"cols"`
		Rows        uint16 `json:"rows"`
		Running     bool   `json:"running"`
		CreatedAtMs int64  `json:"created_at_ms"`
	}
	view := g.PTYAgentView()
	if view == nil {
		return jsonCoordinatorResult(map[string]any{"sessions": []ptyView{}})
	}
	infos := view.List(projectID)
	out := make([]ptyView, 0, len(infos))
	for _, info := range infos {
		out = append(out, ptyView{
			SessionID:   info.SessionID,
			ProjectID:   info.ProjectID,
			Cwd:         info.Cwd,
			Profile:     string(info.Profile),
			Cols:        info.Cols,
			Rows:        info.Rows,
			Running:     info.Running,
			CreatedAtMs: info.CreatedAtMs,
		})
	}
	return jsonCoordinatorResult(map[string]any{"sessions": out})
}

func (g *Gateway) coordProjectPTYWriteStdin(
	ctx context.Context,
	projectID string,
	rawInput json.RawMessage,
) (piruntime.ToolResult, error) {
	var in struct {
		PTYSessionID string `json:"pty_session_id"`
		Input        string `json:"input"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return piruntime.ToolResult{}, fmt.Errorf("invalid pty write input: %w", err)
	}
	ptyID := strings.TrimSpace(in.PTYSessionID)
	if ptyID == "" {
		return piruntime.ToolResult{}, errors.New("pty_session_id is required")
	}
	view := g.PTYAgentView()
	if view == nil {
		return piruntime.ToolResult{}, errors.New("pty agent view unavailable")
	}
	if !hasProjectSandboxedPTY(view, projectID, ptyID) {
		return piruntime.ToolResult{}, fmt.Errorf("sandboxed pty %q not found in project %q", ptyID, projectID)
	}
	if err := view.WriteContext(ctx, ptyID, []byte(in.Input)); err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonCoordinatorResult(map[string]any{
		"ok":             true,
		"pty_session_id": ptyID,
		"bytes_written":  len(in.Input),
	})
}

func hasProjectSandboxedPTY(view *sandbox.AgentPTYView, projectID, ptySessionID string) bool {
	for _, info := range view.List(projectID) {
		if info.SessionID == ptySessionID && info.ProjectID == projectID {
			return true
		}
	}
	return false
}

type parsedToolRelayGrantInput struct {
	targetURL         string
	host              string
	secretKeyRef      string
	headerName        string
	secretValuePrefix string
	allowedMethods    []string
	ttl               time.Duration
}

func parseToolRelayGrantInput(rawInput json.RawMessage) (parsedToolRelayGrantInput, error) {
	var in struct {
		TargetURL         string   `json:"target_url"`
		SecretKeyRef      string   `json:"secret_key_ref"`
		HeaderName        string   `json:"header_name"`
		SecretValuePrefix string   `json:"secret_value_prefix"`
		AllowedMethods    []string `json:"allowed_methods"`
		TTLSeconds        int      `json:"ttl_seconds"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return parsedToolRelayGrantInput{}, fmt.Errorf("invalid tool relay grant input: %w", err)
	}
	targetURL := strings.TrimSpace(in.TargetURL)
	if err := sandbox.ValidatePublicURL(targetURL); err != nil {
		return parsedToolRelayGrantInput{}, err
	}
	parsedURL, err := url.Parse(targetURL)
	if err != nil {
		return parsedToolRelayGrantInput{}, err
	}
	secretRef := strings.TrimSpace(in.SecretKeyRef)
	if secretRef == "" {
		return parsedToolRelayGrantInput{}, errors.New("secret_key_ref is required")
	}
	headerName := strings.TrimSpace(in.HeaderName)
	if headerName == "" {
		headerName = "Authorization"
	}
	ttl := min(time.Duration(in.TTLSeconds)*time.Second, time.Hour)
	return parsedToolRelayGrantInput{
		targetURL:         targetURL,
		host:              parsedURL.Hostname(),
		secretKeyRef:      secretRef,
		headerName:        headerName,
		secretValuePrefix: in.SecretValuePrefix,
		allowedMethods:    in.AllowedMethods,
		ttl:               ttl,
	}, nil
}

func (g *Gateway) authorizeToolRelayHost(ctx context.Context, projectID, sessionID, host, secretRef string) error {
	policyProjectID := projectID
	if policyProjectID == workspaceScopeProjectID {
		policyProjectID = ""
	}
	if g.cfg.Policy != nil && g.cfg.Policy.IsDomainAllowed(host, policyProjectID) {
		return nil
	}
	receipt, decision := g.evaluateGuardianDecision(auth.GuardianActionInput{
		SessionID:      sessionID,
		ProjectID:      policyProjectID,
		ActionKind:     "network_elevation",
		TargetResource: host,
		Transport:      peerTransportName(g.anyActivePeer()),
	})
	if decision == auth.GuardianDeny {
		return fmt.Errorf("tool relay network elevation denied by guardian: %s", receipt.Rationale)
	}
	if decision == auth.GuardianAllowLowRisk {
		return nil
	}
	reply, _, err := g.RequestApproval(ctx, nil, &clefpb.ApprovalRequest{
		ApprovalId:              fmt.Sprintf("ap-relay-%d", time.Now().UTC().UnixNano()),
		SessionId:               sessionID,
		ProjectId:               policyProjectID,
		Kind:                    clefpb.ApprovalKind_APPROVAL_KIND_DOMAIN_ACCESS,
		RiskLevel:               clefpb.RiskLevel_RISK_LEVEL_CRITICAL,
		TargetResource:          host,
		ImpactScope:             fmt.Sprintf("ToolRelay secret-injected access to %s via %s", host, secretRef),
		AllowRememberForProject: true,
	})
	if err != nil {
		return fmt.Errorf("tool relay network elevation rejected: %w", err)
	}
	scope := reply.GetGrantScope()
	if scope != clefpb.GrantScope_GRANT_SCOPE_ONCE && scope != clefpb.GrantScope_GRANT_SCOPE_PROJECT {
		return errors.New("tool relay network elevation denied")
	}
	if scope == clefpb.GrantScope_GRANT_SCOPE_PROJECT && g.cfg.Policy != nil {
		if _, allowErr := g.cfg.Policy.AllowDomain(sandbox.DomainRule{
			Host:      host,
			Scope:     sandbox.ScopeProject,
			ProjectID: policyProjectID,
		}); allowErr != nil {
			slog.Debug("persist tool relay approved domain failed", "host", host, "err", allowErr)
		}
	}
	return nil
}

func (g *Gateway) coordToolRelayRequestGrant(
	ctx context.Context,
	projectID, sessionID string,
	rawInput json.RawMessage,
) (piruntime.ToolResult, error) {
	if g.relay == nil {
		return piruntime.ToolResult{}, errors.New("tool relay unavailable")
	}
	parsed, err := parseToolRelayGrantInput(rawInput)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	val, exists := g.secrets.Get(parsed.secretKeyRef)
	if !exists || val == "" {
		return piruntime.ToolResult{}, fmt.Errorf("secret reference %q not found", parsed.secretKeyRef)
	}
	if err := g.authorizeToolRelayHost(ctx, projectID, sessionID, parsed.host, parsed.secretKeyRef); err != nil {
		return piruntime.ToolResult{}, err
	}
	lease, err := g.relay.IssueGrant(sandbox.RelayGrantSpec{
		SessionID:         sessionID,
		TargetBaseURL:     parsed.targetURL,
		AllowedMethods:    parsed.allowedMethods,
		SecretHeaderName:  parsed.headerName,
		SecretValuePrefix: parsed.secretValuePrefix,
		SecretKeyRef:      parsed.secretKeyRef,
		TTL:               parsed.ttl,
	})
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	g.refreshScrubberSecrets()
	return jsonCoordinatorResult(map[string]any{
		"relay_url":    lease.RelayURL,
		"grant_id":     lease.GrantID,
		"lease_header": lease.LeaseHeader,
		"lease_token":  lease.LeaseSecret,
		"header_name":  parsed.headerName,
		"expires_at":   lease.ExpiresAt.UTC().Format(time.RFC3339),
	})
}

func jsonCoordinatorResult(payload any) (piruntime.ToolResult, error) {
	raw, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return piruntime.TextToolResult(string(raw), nil), nil
}

func (g *Gateway) isActivePluginTool(name string) bool {
	if g.pluginMgr == nil {
		return false
	}
	_, ok := g.pluginMgr.LookupTool(name)
	return ok
}

func (g *Gateway) executePluginCoordinatorTool(
	ctx context.Context,
	projectID, sessionID, name string,
	rawInput json.RawMessage,
) (piruntime.ToolResult, bool, error) {
	if g.pluginMgr == nil {
		return piruntime.ToolResult{}, false, nil
	}
	spec, ok := g.pluginMgr.LookupTool(name)
	if !ok {
		return piruntime.ToolResult{}, false, nil
	}
	if spec.RiskTier == plugins.ToolRiskHigh {
		if err := g.authorizeHighRiskPluginTool(ctx, projectID, sessionID, spec, rawInput); err != nil {
			return piruntime.ToolResult{}, true, err
		}
	}
	res, _, err := g.pluginMgr.InvokeTool(ctx, plugins.PluginToolCall{
		ProjectID: projectID,
		SessionID: sessionID,
		ToolName:  name,
		Input:     rawInput,
	})
	if err != nil {
		return piruntime.ToolResult{}, true, err
	}
	for i := range res.Content {
		if res.Content[i].Text != "" && g.scrubber != nil {
			res.Content[i].Text = g.scrubber.ScrubString(res.Content[i].Text)
		}
	}
	return res, true, nil
}

func (g *Gateway) authorizeHighRiskPluginTool(
	ctx context.Context,
	projectID, sessionID string,
	spec plugins.PluginToolSpec,
	rawInput json.RawMessage,
) error {
	if g.currentPermissionMode() == clefpb.PermissionMode_PERMISSION_MODE_AUTO {
		return nil
	}
	target := spec.PluginID + ":" + spec.Def.Name
	scope := g.scrubber.ScrubString(fmt.Sprintf("Execute high-risk plugin tool %s (%s)", spec.Def.Name, string(rawInput)))
	reply, _, err := g.RequestApproval(ctx, nil, &clefpb.ApprovalRequest{
		ApprovalId:              fmt.Sprintf("ap-plugin-%d", time.Now().UTC().UnixNano()),
		RunId:                   "coord-plugin-" + spec.Def.Name,
		SessionId:               sessionID,
		ProjectId:               projectID,
		Kind:                    clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:               clefpb.RiskLevel_RISK_LEVEL_HIGH,
		TargetResource:          target,
		ImpactScope:             scope,
		AllowRememberForProject: false,
	})
	if err != nil {
		return fmt.Errorf("plugin tool approval rejected: %w", err)
	}
	if reply.GetGrantScope() == clefpb.GrantScope_GRANT_SCOPE_DENY {
		return errors.New("plugin tool approval rejected")
	}
	return nil
}
