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

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

const maxCoordinatorOutputTail = 4000

func (g *Gateway) proposalTools(session string) []mcp.ToolDef {
	return orchestration.ProposalTools(g.proposalKnowledgeEnabled(session))
}

func coordinatorToolsList() []mcp.ToolDef {
	base := append(orchestration.DispatchTools(), orchestration.SecurityTools()...)
	base = append(base, orchestration.KnowledgeTools()...)
	base = append(base, orchestration.WorkspaceTools()...)
	return append(base, a2uiCoordinatorToolDef())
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
	if mode == proposeMode {
		return g.dispatchRun(sid) != "" && g.localProjectThread(g.sessionSnapshot(sid)) && slices.ContainsFunc(g.proposalTools(sid), func(t mcp.ToolDef) bool { return t.Name == tool })
	}
	if mode != "coordinate" && mode != workspaceMode {
		return tool != proposalTool
	}
	return g.dispatchRun(sid) != "" && slices.ContainsFunc(orchestration.DispatchTools(), func(t mcp.ToolDef) bool { return t.Name == tool })
}

func (g *Gateway) coordinatorToolOwner(sess *clefpb.Session) bool {
	return g.isProjectMainChatSession(sess) || g.activeWorkspaceCoordinator(sess)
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
	if !g.allowDispatchTool(trimmedSID, toolName) || g.reviewedChild(sess) {
		return errors.New("tool unavailable outside active dispatch")
	}
	if orchestration.IsWorkspaceTool(toolName) {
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
	case proposalTool, dispatchThreadTool, "project_list_threads", "project_inspect_thread", "project_stop_thread":
		if !g.coordinatorToolOwner(sess) {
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
	if g.proposing(parentSessionID) {
		for i, block := range res.Content {
			res.Content[i].Text = g.scrubber.ScrubString(block.Text)
		}
	}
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
	if run, ok := ctx.Value(coordinatorRequestKey{}).(string); ok && run != g.dispatchRun(parentSessionID) {
		return mcp.ToolResult{}, errors.New("inactive coordinator request")
	}
	if g.directThreadTool(parentSessionID, name) {
		return g.executeThreadCoordinatorTool(ctx, projectID, parentSessionID, name, rawInput)
	}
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

func (g *Gateway) directThreadTool(session, name string) bool {
	return g.proposing(session) || name == proposalTool || name == dispatchThreadTool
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
	scope := ""
	if g.proposing(parentSessionID) {
		scope = parentSessionID
	}
	if orchestration.ProposalKnowledgeRead(name) && scope != "" && g.proposalKnowledgeEnabled(parentSessionID) {
		result, _, err := g.executeKnowledgeCoordinatorTool(projectID, parentSessionID, name, rawInput)
		return result, err
	}
	switch name {
	case proposalTool:
		return g.coordProposeThread(ctx, projectID, parentSessionID, rawInput)
	case dispatchThreadTool:
		return g.coordDispatchThread(ctx, projectID, parentSessionID, rawInput)
	case "project_list_threads":
		return g.coordListThreads(ctx, projectID, scope)
	case "project_inspect_thread":
		return g.coordInspectThread(ctx, projectID, scope, rawInput)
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
