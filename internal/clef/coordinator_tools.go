package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

const maxCoordinatorOutputTail = 4000

func threadParameters() map[string]any {
	return map[string]any{
		"type":     "object",
		"required": []string{"thread_id"},
		"properties": map[string]any{
			"thread_id": map[string]any{"type": "string", "description": "Target thread session ID"},
		},
	}
}

func dispatchTools() []mcp.ToolDef {
	return []mcp.ToolDef{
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
					"cli":          map[string]any{"type": "string", "description": "Optional target CLI id (claude, codex, qwen, agy, gemini, opencode, grok, pi, dsh, or auto/omit to infer from model or inherit main chat)"},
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
			Parameters:  threadParameters(),
		},
		{
			Name:        "project_stop_thread",
			Label:       "Stop Thread Session",
			Description: "Stop a running thread session cleanly.",
			Parameters:  threadParameters(),
		},
	}
}

func coordinatorToolsList() []mcp.ToolDef {
	base := append(dispatchTools(), projectSecurityToolsList()...)
	base = append(base, projectKnowledgeToolsList()...)
	base = append(base, workspaceManagementToolsList()...)
	return append(base, a2uiCoordinatorToolDef())
}

func projectSecurityToolsList() []mcp.ToolDef {
	return []mcp.ToolDef{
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
	defer g.runStateMu.Unlock()
	activity := g.sessionActivity[sessionID]
	activity.status = status
	g.sessionActivity[sessionID] = activity
}

func (g *Gateway) sessionStatus(sessionID string) string {
	g.runStateMu.RLock()
	defer g.runStateMu.RUnlock()
	return fallbackStr(g.sessionActivity[sessionID].status, "done")
}

func (g *Gateway) setSessionLastOutput(sessionID, output string) {
	if sessionID == "" {
		return
	}
	g.runStateMu.Lock()
	defer g.runStateMu.Unlock()
	activity := g.sessionActivity[sessionID]
	activity.lastOutput = truncateOutputTail(output, maxCoordinatorOutputTail)
	g.sessionActivity[sessionID] = activity
}

func (g *Gateway) lastSessionOutput(sessionID string) string {
	g.runStateMu.RLock()
	defer g.runStateMu.RUnlock()
	return g.sessionActivity[sessionID].lastOutput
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

func (g *Gateway) allowDispatchTool(sid, tool string) bool {
	mode, _ := g.turnModes.Load(sid)
	if mode != "coordinate" {
		return true
	}
	return g.dispatchRun(sid) != "" && slices.ContainsFunc(dispatchTools(), func(t mcp.ToolDef) bool { return t.Name == tool })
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
	if !g.allowDispatchTool(trimmedSID, toolName) {
		return errors.New("tool unavailable outside active dispatch")
	}
	if isWorkspaceManagementTool(toolName) {
		return g.authorizeWorkspaceScopedTool(sess, projectID, toolName)
	}
	if g.isSessionTool(toolName) {
		return authorizeRenderSurfaceScope(sess, projectID)
	}
	if sess.GetProjectId() == "" || sess.GetProjectId() != projectID {
		return fmt.Errorf("session %q does not belong to project %q", trimmedSID, projectID)
	}
	if g.ProjectDir(projectID) == "" {
		return fmt.Errorf("unknown or unconfigured project %q", projectID)
	}
	switch toolName {
	case "project_dispatch_thread", "project_list_threads", "project_inspect_thread", "project_stop_thread":
		if !g.isProjectMainChatSession(sess) {
			return fmt.Errorf("tool %q is restricted to project main coordinator sessions", toolName)
		}
	}
	return nil
}

func (g *Gateway) authorizeWorkspaceScopedTool(sess *clefpb.Session, projectID, toolName string) error {
	if isGeneralChatSession(sess) {
		if projectID != workspaceScopeProjectID {
			return fmt.Errorf("general session %q must use workspace scope", sess.GetId())
		}
		return nil
	}
	if g.isProjectMainChatSession(sess) {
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
) (mcp.ToolResult, error) {
	if err := g.authorizeCoordinatorSessionScope(projectID, parentSessionID, name); err != nil {
		return mcp.ToolResult{}, err
	}
	hookProjectID := projectID
	if hookProjectID == workspaceScopeProjectID {
		hookProjectID = ""
	}
	if blocked, reason := g.dispatchHook(ctx, hookProjectID, parentSessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE, name, map[string]any{
		"toolName": name,
		"input":    string(rawInput),
	}); blocked {
		return mcp.ToolResult{}, hookBlockedError(reason)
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
) (mcp.ToolResult, error) {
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
		return mcp.ToolResult{}, fmt.Errorf("unknown or unconfigured project %q", projectID)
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
) (mcp.ToolResult, bool, error) {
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
		return mcp.ToolResult{}, false, nil
	}
}

func (g *Gateway) executeThreadCoordinatorTool(
	ctx context.Context,
	projectID, parentSessionID, name string,
	rawInput json.RawMessage,
) (mcp.ToolResult, error) {
	switch name {
	case "project_dispatch_thread":
		return g.coordDispatchThread(ctx, projectID, parentSessionID, rawInput)
	case "project_list_threads":
		return g.coordListThreads(ctx, projectID)
	case "project_inspect_thread":
		return g.coordInspectThread(ctx, projectID, rawInput)
	case "project_stop_thread":
		return g.coordStopThread(projectID, rawInput)
	default:
		return mcp.ToolResult{}, fmt.Errorf("unknown coordinator tool %q", name)
	}
}

func jsonCoordinatorResult(payload any) (mcp.ToolResult, error) {
	raw, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return mcp.TextToolResult(string(raw), nil), nil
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
) (mcp.ToolResult, bool, error) {
	if g.pluginMgr == nil {
		return mcp.ToolResult{}, false, nil
	}
	spec, ok := g.pluginMgr.LookupTool(name)
	if !ok {
		return mcp.ToolResult{}, false, nil
	}
	if spec.RiskTier == plugins.ToolRiskHigh || spec.RiskTier == plugins.ToolRiskConfirm {
		if err := g.authorizeHighRiskPluginTool(ctx, projectID, sessionID, spec, rawInput); err != nil {
			return mcp.ToolResult{}, true, err
		}
	}
	res, _, err := g.pluginMgr.InvokeTool(ctx, plugins.PluginToolCall{
		ProjectID: projectID,
		SessionID: sessionID,
		ToolName:  name,
		Input:     rawInput,
	})
	if err != nil {
		return mcp.ToolResult{}, true, err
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
	target := spec.PluginID + ":" + spec.Def.Name
	scope := g.scrubber.ScrubString(fmt.Sprintf("Execute plugin tool %s (%s)", spec.Def.Name, string(rawInput)))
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

func (g *Gateway) isSessionTool(toolName string) bool {
	return toolName == "ui_render_surface" || toolName == "tool_relay_request_grant" || g.isActivePluginTool(toolName)
}
