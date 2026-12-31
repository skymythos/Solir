package clef

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/clef/a2ui"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) authorizeAgentTurn(
	ctx context.Context,
	conn *peerConn,
	projectID, runID string, req *clefpb.SendPromptRequest,
	skipApproval bool,
) error {
	sessionID, prompt := req.GetSessionId(), req.GetPrompt()
	if skipApproval {
		return nil
	}
	risk := adapters.AssessTurn(prompt)
	if !g.strictRun(sessionID) && !risk.RequiresApproval {
		return nil
	}
	toolID := req.GetToolId()
	if req.GetHandoffConfirmed() || len(req.GetAttachments()) > 0 {
		toolID = ""
	}
	reply, _, err := g.requestApproval(ctx, conn, &clefpb.ApprovalRequest{
		ApprovalId:     "ap-" + runID,
		RunId:          runID,
		SessionId:      sessionID,
		ProjectId:      projectID,
		Kind:           clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:      approvalRiskLevel(risk.Critical),
		TargetResource: prompt,
		ImpactScope:    "Execute high-impact agent action in workspace",
	}, toolID, "prompt", req.GetWorkspaceMode(), req.GetAgentProfileId())
	if err == nil && reply.GetGrantScope() != clefpb.GrantScope_GRANT_SCOPE_DENY {
		return nil
	}
	if err != nil {
		return fmt.Errorf("approval rejected: %w", err)
	}
	return errors.New("approval rejected")
}

func (g *Gateway) executeAgentTurn(ctx context.Context, conn *peerConn, runID string, sendReq *clefpb.SendPromptRequest) error {
	return g.executeAgentTurnInternal(ctx, conn, runID, sendReq, false)
}

func (g *Gateway) executeAgentTurnInternal(ctx context.Context, conn *peerConn, runID string, req *clefpb.SendPromptRequest, skipApproval bool) error {
	sid := req.GetSessionId()
	if _, err := g.activeSession(sid); err != nil {
		return err
	}
	ctx, err := g.reserveRun(ctx, runID, req)
	if err != nil {
		return err
	}
	start := time.Now()
	response, err := g.performAgentTurn(ctx, conn, runID, req, skipApproval)
	return g.finishLocalRun(req, runID, err, response.Usage, max(time.Since(start).Milliseconds(), 1))
}

func (g *Gateway) performAgentTurn(ctx context.Context, conn *peerConn, runID string, sendReq *clefpb.SendPromptRequest, skipApproval bool) (parsedCLIOutput, error) {
	sessionID, toolID, prompt := sendReq.GetSessionId(), sendReq.GetToolId(), sendReq.GetPrompt()
	ctx, conn, release := g.bindRun(ctx, conn, runID, sendReq)
	defer release()
	projectID := g.sessionSnapshot(sessionID).GetProjectId()
	defer g.revokeSessionRelayGrants(sessionID)
	if dispatchMode(sendReq.GetWorkspaceMode()) {
		defer g.finishDispatch(sessionID, runID)
	}
	if err := g.authorizeAgentTurn(ctx, conn, projectID, runID, sendReq, skipApproval); err != nil {
		return parsedCLIOutput{}, err
	}
	if blocked, reason := g.dispatchHook(ctx, projectID, sessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_MODEL_REQUEST, toolID, map[string]any{"runId": runID, "toolId": toolID, "model": sendReq.GetModel(), "prompt": prompt}); blocked {
		return parsedCLIOutput{}, hookBlockedError(reason)
	}
	if err := ctx.Err(); err != nil {
		return parsedCLIOutput{}, err
	}
	return g.performAuthorizedTurn(ctx, conn, runID, sendReq)
}

func (g *Gateway) performAuthorizedTurn(ctx context.Context, conn *peerConn, runID string, sendReq *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
	sessionID, toolID, prompt := sendReq.SessionId, sendReq.ToolId, sendReq.Prompt
	unlock, err := g.workspaceWriters.Acquire(ctx, sendReq, g.sessionSnapshot, g.workspaceRootDir)
	if err != nil {
		return parsedCLIOutput{}, err
	}
	if unlock != nil {
		defer unlock()
		defer g.finishTurnSnapshot(sessionID, runID)
	}
	if err := g.checkTurnRepair(ctx, sessionID); err != nil {
		return parsedCLIOutput{}, err
	}
	if err := g.markAuthorizedDispatch(ctx, sessionID, runID); err != nil {
		return parsedCLIOutput{}, err
	}
	g.applyTurnScope(sendReq)
	if len(sendReq.ThreadStarts) != 0 {
		return parsedCLIOutput{}, g.dispatchApprovedThreads(ctx, runID, sendReq)
	}
	blockID := "blk-a-" + runID
	if !g.shouldUseStructuredAdapter(toolID) {
		g.emitFallbackTurnStartedBlock(sessionID, runID, blockID, toolID)
	}
	g.refreshTurnGitCheckpoint(ctx, sessionID, runID, prompt, sendReq.WorkspaceMode)
	goal := turnGoal(ctx)
	out, streamed, err := g.dispatchWithDecisions(ctx, conn, runID, blockID, goal.modelRequest(sendReq))
	if ctx.Err() != nil {
		return parsedCLIOutput{Usage: out.Usage}, ctx.Err()
	}
	if out.Text == "" && err != nil {
		out.Text = err.Error()
	}
	out.Text = g.scrubber.ScrubString(out.Text)
	visible := goal.visibleText(out.Text)
	g.setSessionLastOutput(sessionID, visible)
	if !streamed {
		g.completeFallbackAssistantBlock(sessionID, runID, blockID, toolID, visible, err != nil)
	}
	return out, err
}

func (g *Gateway) emitFallbackTurnStartedBlock(sessionID, runID, blockID, toolID string) {
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, sessionID, &clefpb.StreamBlock{
		Id: blockID, SessionId: sessionID, Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT, ToolId: toolID, Streaming: true,
		Meta:      &clefpb.StreamBlockMeta{TurnId: runID, Phase: defaultFinalAnswerPhase},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
}

func (g *Gateway) dispatchTurnCompletionHooks(
	ctx context.Context,
	projectID, sessionID, runID, toolID, model, finalStatus, errMsg string,
	durationMs int64,
	execErr error,
) {
	postCtx := context.WithoutCancel(ctx)
	payload := map[string]any{
		"runId":      runID,
		"toolId":     toolID,
		"model":      model,
		"status":     finalStatus,
		"error":      errMsg,
		"durationMs": durationMs,
	}
	g.dispatchHook(postCtx, projectID, sessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_POST_MODEL_REQUEST, toolID, payload)
	if errors.Is(execErr, context.Canceled) {
		g.dispatchHook(postCtx, projectID, sessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_INTERRUPT, toolID, payload)
	}
	g.dispatchHook(postCtx, projectID, sessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_STOP, toolID, payload)
}

func (g *Gateway) completeFallbackAssistantBlock(sessionID, runID, blockID, toolID, scrubbed string, failed bool) {
	extracted := a2ui.Extract(scrubbed)
	prose := extracted.Prose
	if prose != "" {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA, sessionID, &clefpb.ItemDelta{
			SessionId: sessionID, BlockId: blockID, Delta: prose,
		})
	}
	block := &clefpb.StreamBlock{
		Id: blockID, SessionId: sessionID, Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT, ToolId: toolID, Content: prose,
		Meta:      &clefpb.StreamBlockMeta{TurnId: runID, Phase: defaultFinalAnswerPhase, IsError: failed},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	g.publishCompletedItem(block, sessionlog.BlockText, toolID, strings.TrimSpace(prose) != "" || len(extracted.Surfaces) == 0)
	if len(extracted.Surfaces) > 0 {
		g.emitA2uiSurfaceBlocks(sessionID, runID, toolID, extracted.Surfaces)
	}
}

func (g *Gateway) dispatchAgentTurnBackend(
	ctx context.Context,
	conn *peerConn,
	runID, blockID string,
	sendReq *clefpb.SendPromptRequest,
) (parsedCLIOutput, bool, error) {
	if g.toolExecHook != nil {
		out, err := g.toolExecHook(ctx, sendReq)
		return out, false, err
	}
	if g.shouldUseStructuredAdapter(sendReq.GetToolId()) {
		return g.runStructuredTurn(ctx, conn, runID, blockID, sendReq)
	}
	out, err := g.runSandboxedTool(ctx, runID, sendReq)
	return out, false, err
}

func (g *Gateway) mergeCoordinatorForRun(
	sessionID, toolID, systemPrompt string,
	mcpServers map[string]any,
) (coordRunConfig, string, map[string]any, error) {
	coordCfg, coordMCP, coordErr := g.prepareCoordinatorForRun(sessionID)
	if coordErr != nil {
		return coordRunConfig{}, "", nil, coordErr
	}
	if len(coordMCP) > 0 {
		if mcpServers == nil {
			mcpServers = make(map[string]any, len(coordMCP))
		}
		maps.Copy(mcpServers, coordMCP)
	}
	if coordCfg.SystemPrompt != "" {
		systemPrompt = combinePromptSections(buildCoordinatorPromptForCLI(toolID, coordCfg), systemPrompt)
	}
	return coordCfg, systemPrompt, mcpServers, nil
}

func (g *Gateway) runSandboxedTool(ctx context.Context, runID string, sendReq *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
	turn, err := g.prepareTurnRequest(ctx, runID, sendReq)
	if err != nil {
		return parsedCLIOutput{}, err
	}
	if turn.PathOnlyImage || len(turn.Images) > 0 {
		g.publishImageFallback(turn.SessionID, runID, turn.ToolID)
	}
	spec := turn.ExecSpecBase
	spec.SessionID = turn.SessionID
	spec.WorkDir = turn.WorkDir
	spec.Binary = turn.BinaryPath
	spec.Env = turn.Env
	spec.EnvUnset = turn.EnvUnset
	prompt := cliPrompt(turn.ToolID, turn.Prompt, turn.SystemPrompt)
	spec.Args = slices.Concat(turn.ExtraArgs, buildToolPromptArgs(turn.ToolID, prompt, turn.Model, turn.Effort, turn.Attachments))
	prepared, err := g.cfg.Driver.Prepare(ctx, spec)
	if err != nil {
		return parsedCLIOutput{}, err
	}
	defer prepared.Cleanup()
	out, err := prepared.Cmd.CombinedOutput()
	if err != nil {
		return formatSandboxedToolError(turn.ToolID, turn.Model, out, err), err
	}
	return parseCLIOutputAndUsage(turn.ToolID, turn.Model, string(out)), nil
}

func formatSandboxedToolError(toolID, model string, out []byte, runErr error) parsedCLIOutput {
	if len(out) == 0 {
		return parsedCLIOutput{Text: runErr.Error()}
	}
	return parseCLIOutputAndUsage(toolID, model, string(out))
}

const agySignedOut = "Antigravity is signed out in this profile."
const agyDisconnected = "Antigravity profile keychain unavailable."

func (g *Gateway) checkAgySandboxAuth(
	ctx context.Context,
	sessionID, profileID, binPath, workDir string,
	envOverlay map[string]string,
	layout *sandbox.SandboxLayout,
) (string, bool) {
	checkCtx, cancel := authCheckBudget.bind(ctx)
	defer cancel()
	if err := layout.CheckProfileKeychain(profileID); err != nil {
		return agyDisconnected, false
	}
	prepared, err := g.cfg.Driver.Prepare(checkCtx, sandbox.ExecSpec{
		SessionID:       sessionID,
		ProfileID:       profileID,
		WorkDir:         workDir,
		Binary:          binPath,
		Args:            []string{"login", "--status"},
		Env:             envOverlay,
		Layout:          layout,
		UserHome:        g.cfg.UserHome,
		ReadOnlyWorkDir: true,
		ProxyURL:        g.ProxyURL(),
	})
	if err != nil {
		return "Cannot check Antigravity login in this sandbox.", false
	}
	defer prepared.Cleanup()
	out, err := prepared.Cmd.CombinedOutput()
	if err == nil {
		return "", true
	}
	if strings.Contains(strings.ToLower(string(out)), "not signed in") {
		return agySignedOut, false
	}
	return "Cannot verify Antigravity login. Check the CLI and connection, then retry.", false
}

func (g *Gateway) resolveRunWorkDir(sessionID string) string {
	sess := g.sessionSnapshot(sessionID)
	if path := sess.GetWorktreePath(); path != "" {
		return path
	}
	return g.ProjectDir(sess.GetProjectId())
}

func (g *Gateway) checkPromptAttachments(sess *clefpb.Session, refs []string) error {
	if len(refs) == 0 {
		return nil
	}
	if sess.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
		return errors.New("remote sessions do not support local attachments")
	}
	remaining := maxAttachmentUploadBytes
	for i, raw := range refs {
		refs[i] = strings.TrimSpace(raw)
		source, err := g.attachmentSource(sess.GetId(), refs[i], remaining)
		if err != nil {
			return err
		}
		remaining -= len(source.data)
	}
	return nil
}
