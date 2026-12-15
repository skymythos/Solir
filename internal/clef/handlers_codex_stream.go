package clef

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

type codexStreamBridge struct {
	gw          *Gateway
	ctx         context.Context
	conn        *peerConn
	sessionID   string
	projectID   string
	runID       string
	mainBlockID string

	mu            sync.Mutex
	streamedText  bool
	thinkingID    string
	thinkingBuf   strings.Builder
	emittedBlocks map[string]bool
	approvalWG    sync.WaitGroup
}

func (g *Gateway) shouldUseCodexStructuredAdapter(toolID string) bool {
	return g.toolExecHook == nil && g.adapters != nil && strings.EqualFold(strings.TrimSpace(toolID), "codex")
}

func (g *Gateway) runCodexStructuredTurn(
	ctx context.Context,
	conn *peerConn,
	sessionID, runID, mainBlockID, prompt string,
	sendReq *clefpb.SendPromptRequest,
) (parsedCLIOutput, bool, error) {
	turnReq, earlyOut, earlyErr := g.prepareCodexTurnRequest(sessionID, runID, prompt, sendReq)
	if earlyErr != nil || earlyOut != nil {
		if earlyOut != nil {
			return *earlyOut, false, earlyErr
		}
		return parsedCLIOutput{}, false, earlyErr
	}

	bridge := &codexStreamBridge{
		gw:            g,
		ctx:           ctx,
		conn:          conn,
		sessionID:     sessionID,
		projectID:     resolveCodexTurnProjectID(g, sessionID, sendReq.GetProjectId()),
		runID:         runID,
		mainBlockID:   mainBlockID,
		emittedBlocks: make(map[string]bool),
	}

	res, runErr := g.adapters.RunTurn(ctx, turnReq, bridge.handleEvent)
	bridge.finish()
	usage := buildCodexContextUsage(res, sendReq.GetModel())
	text := res.Text
	if text == "" && runErr != nil {
		text = runErr.Error()
	}
	return parsedCLIOutput{Text: text, Usage: usage}, bridge.didStreamText(), runErr
}

func (g *Gateway) prepareCodexTurnRequest(
	sessionID, runID, prompt string,
	sendReq *clefpb.SendPromptRequest,
) (adapters.TurnRequest, *parsedCLIOutput, error) {
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		return adapters.TurnRequest{}, nil, err
	}
	attachments, err := g.resolveValidatedAttachments(sessionID, sendReq.GetAttachments(), layout)
	if err != nil {
		return adapters.TurnRequest{}, nil, err
	}
	binPath := g.resolveToolBinary("codex")
	if binPath == "" {
		return adapters.TurnRequest{}, &parsedCLIOutput{
			Text: `Tool "codex" is not installed yet. Open Settings -> Safety & Isolation to enable host discovery or set a custom path.`,
		}, nil
	}

	ep, baseMCPs := g.prepareComputerUseForRun()
	systemPrompt, mcpServers, mountedEnv := g.resolveMountedRunContext(sendReq.GetMountedSkills(), sendReq.GetMountedMcps(), baseMCPs)
	if profilePrompt := g.resolveSessionAgentProfilePrompt(sessionID); profilePrompt != "" {
		systemPrompt = combinePromptSections(profilePrompt, systemPrompt)
	}
	systemPrompt = appendBuiltinA2UISkillPrompt(systemPrompt)
	coordCfg, systemPrompt, mcpServers := g.mergeCoordinatorForRun(sessionID, "codex", systemPrompt, mcpServers)

	prep, err := isolation.PrepareEphemeralRun(isolation.AgentRunSpec{
		RunID:        runID,
		SolirHome:    layout.Root,
		CLI:          "codex",
		MCPServers:   mcpServers,
		SystemPrompt: systemPrompt,
	})
	if err != nil {
		return adapters.TurnRequest{}, nil, err
	}

	snap := g.cfg.Policy.Snapshot()
	extraArgs := append([]string(nil), prep.CLIArgs...)
	envOverlay := buildToolEnvOverlay(prep.EnvOverlay, ep, g.RuntimeSecrets(), mountedEnv)
	if coordCfg.Token != "" {
		envOverlay["SOLIR_COORDINATOR_TOKEN"] = coordCfg.Token
	}
	envUnset := g.applyMaasRunBinding(layout.Root, "codex", sendReq.GetModel(), envOverlay, &extraArgs)

	if authMsg, ok := g.ensureCodexSandboxAuthReady(layout.ProfileHome(snap.ActiveProfileID), envOverlay); !ok {
		return adapters.TurnRequest{}, &parsedCLIOutput{Text: authMsg}, fmt.Errorf("codex sandbox authentication required")
	}

	workDir := g.resolveRunWorkDir(sessionID, sendReq.GetProjectId())
	execGrants := g.buildCodexExecGrants(snap.PathGrants, attachments, binPath, layout.Root, coordCfg.IsMainChat)
	userPrompt := g.buildCodexUserPrompt(sessionID, runID, prompt, attachments)
	isolationKey := computeCodexWorkerIsolationKey(
		snap.ActiveProfileID,
		coordCfg,
		envOverlay["CODEX_HOME"],
		extraArgs,
		execGrants,
		g.pluginToolsRevision(),
	)

	return adapters.TurnRequest{
		SessionID:          sessionID,
		RunID:              runID,
		ToolID:             "codex",
		BinaryPath:         binPath,
		WorkDir:            workDir,
		Prompt:             userPrompt,
		Model:              sendReq.GetModel(),
		Effort:             sendReq.GetEffort(),
		SystemPrompt:       systemPrompt,
		WorkerIsolationKey: isolationKey,
		ExtraArgs:          extraArgs,
		Attachments:        attachments,
		ApprovalPolicy:     codexApprovalPolicyForMode(g.currentPermissionMode()),
		ReadOnly:           coordCfg.IsMainChat,
		Env:                envOverlay,
		EnvUnset:           envUnset,
		ScrubFunc:          g.scrubber.ScrubString,
		ExecSpecBase: sandbox.ExecSpec{
			ProfileID:         snap.ActiveProfileID,
			ReadOnlyWorkDir:   coordCfg.IsMainChat,
			Layout:            layout,
			UserHome:          g.cfg.UserHome,
			Grants:            execGrants,
			ProxyURL:          g.ProxyURL(),
			ComputerUseSocket: ep.SocketPath,
			ComputerUseBinary: ep.BinaryPath,
			CoordinatorSocket: coordCfg.SocketPath,
			CoordinatorBinary: coordCfg.BinaryPath,
		},
	}, nil, nil
}

func (g *Gateway) buildCodexExecGrants(
	base []sandbox.PathGrant,
	attachments []string,
	binPath, layoutRoot string,
	readOnly bool,
) []sandbox.PathGrant {
	grants := g.grantsWithExplicitBinaryDir(
		appendAttachmentReadGrants(base, attachments, layoutRoot, g.cfg.UserHome),
		binPath,
		layoutRoot,
	)
	if readOnly {
		return clampGrantsReadOnly(grants)
	}
	return grants
}

func (g *Gateway) buildCodexUserPrompt(sessionID, runID, prompt string, attachments []string) string {
	userPrompt := appendAttachmentsToPrompt(prompt, attachments)
	if g.adapters.HasThread(sessionID) {
		return userPrompt
	}
	history := g.buildRecentSessionHistoryContext(sessionID, runID)
	if history == "" {
		return userPrompt
	}
	return history + "\n\n[Current User Request]\n" + userPrompt
}

func (g *Gateway) ensureCodexSandboxAuthReady(profileHome string, envOverlay map[string]string) (string, bool) {
	if msg, ok := g.checkMaasCredentialReady("codex"); !ok {
		return msg, false
	}
	return checkCodexSandboxAuthReady(profileHome, envOverlay)
}

func checkCodexSandboxAuthReady(profileHome string, envOverlay map[string]string) (string, bool) {
	if strings.TrimSpace(envOverlay["SOLIR_MAAS_API_KEY"]) != "" {
		return "", true
	}
	if strings.TrimSpace(envOverlay["OPENAI_API_KEY"]) != "" {
		return "", true
	}
	if strings.TrimSpace(envOverlay["CODEX_HOME"]) != "" {
		return "", true
	}
	authPath := filepath.Join(profileHome, ".codex", "auth.json")
	if info, err := os.Stat(authPath); err == nil && !info.IsDir() && info.Size() > 0 {
		return "", true
	}
	msg := fmt.Sprintf(
		"Codex is not signed in inside the Solir sandbox yet. Open Settings -> Safety & Isolation and import host Codex auth, configure a Model Provider, or run:\nHOME=%q codex login",
		profileHome,
	)
	return msg, false
}

func codexApprovalPolicyForMode(mode clefpb.PermissionMode) string {
	if mode == clefpb.PermissionMode_PERMISSION_MODE_STRICT {
		return "untrusted"
	}
	return "on-request"
}

func resolveCodexTurnProjectID(g *Gateway, sessionID, reqProjectID string) string {
	if pid := strings.TrimSpace(reqProjectID); pid != "" {
		return pid
	}
	if sess := g.sessionSnapshot(sessionID); sess != nil {
		return strings.TrimSpace(sess.GetProjectId())
	}
	return ""
}

func computeCodexWorkerIsolationKey(
	profileID string,
	coordCfg coordRunConfig,
	codexHome string,
	extraArgs []string,
	grants []sandbox.PathGrant,
	pluginToolsRev uint64,
) string {
	h := sha256.New()
	writeHashParts(h, "profile", profileID)
	writeHashParts(h, "codexHome", codexHome)
	writeHashParts(h, "coordSock", coordCfg.SocketPath)
	writeHashParts(h, "coordSess", coordCfg.SessionID)
	writeHashParts(h, "readOnly", fmt.Sprintf("%t", coordCfg.IsMainChat))
	writeHashParts(h, "pluginToolsRev", strconv.FormatUint(pluginToolsRev, 10))
	for _, arg := range extraArgs {
		writeHashParts(h, "arg", arg)
	}
	grantParts := make([]string, 0, len(grants))
	for _, gr := range grants {
		grantParts = append(grantParts, fmt.Sprintf("%s|%s|%s", gr.Path, gr.Access, gr.Scope))
	}
	slices.Sort(grantParts)
	for _, gp := range grantParts {
		writeHashParts(h, "grant", gp)
	}
	return hex.EncodeToString(h.Sum(nil))[:24]
}

func writeHashParts(h interface{ Write([]byte) (int, error) }, k, v string) {
	if _, err := h.Write([]byte(k + "=" + v + "\n")); err != nil {
		slog.Debug("codex worker key hash write failed", "err", err)
	}
}

func buildCodexContextUsage(res adapters.TurnResult, fallbackModel string) *clefpb.ContextUsage {
	total := res.InputTokens + res.OutputTokens
	if total <= 0 {
		return nil
	}
	model := strings.TrimSpace(res.Model)
	if model == "" {
		model = strings.TrimSpace(fallbackModel)
	}
	window := res.ContextWindow
	if window <= 0 {
		window = tools.ContextWindowForModel("codex", model)
	}
	return &clefpb.ContextUsage{
		InputTokens:   res.InputTokens,
		CachedTokens:  res.CacheReadTokens,
		OutputTokens:  res.OutputTokens,
		TotalTokens:   total,
		ContextWindow: window,
		Model:         model,
		Cli:           "codex",
		Source:        "reported",
	}
}

func (b *codexStreamBridge) didStreamText() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.streamedText
}

func (b *codexStreamBridge) handleEvent(ev adapters.CanonicalEvent) {
	switch ev.Kind {
	case adapters.EventTextDelta:
		b.emitTextDelta(ev.Text)
	case adapters.EventThinkingDelta:
		b.emitThinkingDelta(ev.Text)
	case adapters.EventToolCall:
		b.emitToolCall(ev)
	case adapters.EventPlanUpdated:
		b.emitPlan(ev)
	case adapters.EventDiff:
		b.emitDiff(ev)
	case adapters.EventApprovalNeeded:
		if ev.Approval != nil {
			b.spawnApprovalHandler(*ev.Approval)
		}
	}
}

func (b *codexStreamBridge) emitTextDelta(delta string) {
	if delta == "" {
		return
	}
	b.mu.Lock()
	b.streamedText = true
	b.mu.Unlock()
	b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA, b.sessionID, &clefpb.ItemDelta{
		SessionId: b.sessionID,
		BlockId:   b.mainBlockID,
		Delta:     delta,
	})
}

func (b *codexStreamBridge) emitThinkingDelta(delta string) {
	if delta == "" {
		return
	}
	b.mu.Lock()
	started := b.thinkingID != ""
	if !started {
		b.thinkingID = "blk-think-" + b.runID
	}
	blockID := b.thinkingID
	b.thinkingBuf.WriteString(delta)
	b.mu.Unlock()

	if !started {
		b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, b.sessionID, &clefpb.StreamBlock{
			Id:        blockID,
			SessionId: b.sessionID,
			Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
			Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_THINKING,
			ToolId:    "codex",
			Title:     "Reasoning",
			Streaming: true,
			CreatedAt: time.Now().UTC().Format(time.RFC3339),
		})
	}
	b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA, b.sessionID, &clefpb.ItemDelta{
		SessionId: b.sessionID,
		BlockId:   blockID,
		Delta:     delta,
	})
}

func (b *codexStreamBridge) emitToolCall(ev adapters.CanonicalEvent) {
	key := "tool:" + fallbackStr(ev.BlockID, ev.Title+":"+ev.Text)
	seq, ok := b.markBlockEmitted(key)
	if !ok {
		return
	}
	blockID := fmt.Sprintf("blk-tool-%s-%s", b.runID, sanitizeCodexBlockSuffix(ev.BlockID, seq))
	blk := &clefpb.StreamBlock{
		Id:        blockID,
		SessionId: b.sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL,
		ToolId:    "codex",
		Title:     fallbackStr(ev.Title, "tool"),
		Content:   ev.Text,
		Streaming: false,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, b.sessionID, blk)
	b.persistAuxiliaryBlock(blockID, sessionlog.BlockToolCall, blk.GetTitle(), blk.GetContent())
}

func (b *codexStreamBridge) emitPlan(ev adapters.CanonicalEvent) {
	content := formatCodexPlanMarkdown(ev.PlanObjective, ev.PlanSteps)
	if content == "" {
		return
	}
	blockID := "blk-plan-" + b.runID
	blk := &clefpb.StreamBlock{
		Id:        blockID,
		SessionId: b.sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE,
		ToolId:    "codex",
		Title:     "Plan",
		Content:   content,
		Streaming: false,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, b.sessionID, blk)
}

func (b *codexStreamBridge) emitDiff(ev adapters.CanonicalEvent) {
	if strings.TrimSpace(ev.Text) == "" {
		return
	}
	blockID := "blk-diff-" + b.runID
	blk := &clefpb.StreamBlock{
		Id:        blockID,
		SessionId: b.sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_DIFF,
		ToolId:    "codex",
		Title:     fallbackStr(ev.Title, "Workspace Diff"),
		Content:   ev.Text,
		Streaming: false,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, b.sessionID, blk)
	b.persistAuxiliaryBlock(blockID, sessionlog.BlockDiff, blk.GetTitle(), blk.GetContent())
}

func (b *codexStreamBridge) spawnApprovalHandler(prompt adapters.ApprovalPrompt) {
	b.approvalWG.Go(func() {
		decision := b.resolveCodexApproval(prompt)
		if err := b.gw.adapters.RespondApproval(b.sessionID, prompt.RequestID, decision); err != nil {
			slog.Debug("codex respond approval skipped", "sessionId", b.sessionID, "requestId", prompt.RequestID, "err", err)
		}
	})
}

func (b *codexStreamBridge) evaluateCodexGuardian(prompt adapters.ApprovalPrompt, destructive bool) (string, bool) {
	if b.gw.guardian == nil {
		return "", false
	}
	receipt, err := b.gw.guardian.Evaluate(auth.GuardianActionInput{
		SessionID:      b.sessionID,
		ProjectID:      b.projectID,
		ActionKind:     "codex_" + fallbackStr(prompt.Kind, "command_execution"),
		TargetResource: prompt.Target,
		Command:        prompt.Target,
		Transport:      "unix-socket",
		Destructive:    destructive,
	})
	if err != nil {
		return "", false
	}
	b.gw.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_AUDIT_RECORDED,
		b.sessionID,
		auditReceiptToPB(receipt),
	)
	if receipt.Decision == auth.GuardianAllowLowRisk {
		return "accept", true
	}
	if receipt.Decision == auth.GuardianDeny {
		return "decline", true
	}
	return "", false
}

func (b *codexStreamBridge) resolveCodexApproval(prompt adapters.ApprovalPrompt) string {
	destructive := isCodexPromptDestructive(prompt)
	if decision, handled := b.evaluateCodexGuardian(prompt, destructive); handled {
		return decision
	}

	b.gw.setSessionRunStatus(b.sessionID, "waiting_approval")
	defer b.gw.setSessionRunStatus(b.sessionID, "running")

	reply, _, err := b.gw.RequestApproval(b.ctx, b.conn, &clefpb.ApprovalRequest{
		ApprovalId:              fmt.Sprintf("ap-codex-%s-%s", b.runID, sanitizeCodexBlockSuffix(prompt.RequestID, 0)),
		RunId:                   b.runID,
		SessionId:               b.sessionID,
		ProjectId:               b.projectID,
		Kind:                    clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:               codexApprovalRiskLevel(prompt, destructive),
		TargetResource:          prompt.Target,
		ImpactScope:             fallbackStr(prompt.ImpactScope, "Codex action requires approval"),
		AllowRememberForProject: !destructive,
	})
	if err != nil {
		return "decline"
	}
	return mapGrantScopeToCodexDecision(reply.GetGrantScope())
}

func (b *codexStreamBridge) finish() {
	b.approvalWG.Wait()
	b.mu.Lock()
	thinkID := b.thinkingID
	thinkContent := b.thinkingBuf.String()
	b.mu.Unlock()
	if thinkID == "" {
		return
	}
	blk := &clefpb.StreamBlock{
		Id:        thinkID,
		SessionId: b.sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_THINKING,
		ToolId:    "codex",
		Title:     "Reasoning",
		Content:   thinkContent,
		Streaming: false,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, b.sessionID, blk)
	b.persistAuxiliaryBlock(thinkID, sessionlog.BlockThinking, blk.GetTitle(), thinkContent)
}

func (b *codexStreamBridge) markBlockEmitted(key string) (int, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.emittedBlocks[key] {
		return 0, false
	}
	b.emittedBlocks[key] = true
	return len(b.emittedBlocks), true
}

func (b *codexStreamBridge) persistAuxiliaryBlock(blockID string, kind sessionlog.StreamBlockKind, title, content string) {
	if b.gw.cfg.Sessions == nil || strings.TrimSpace(content) == "" {
		return
	}
	if _, _, err := b.gw.cfg.Sessions.Append(sessionlog.AppendInput{
		SessionID: b.sessionID,
		CLI:       "codex",
		Type:      "item.completed",
		BlockID:   blockID,
		BlockKind: kind,
		Payload:   map[string]string{"title": title, "content": content, "cli": "codex"},
	}); err != nil {
		slog.Debug("append codex auxiliary block failed", "sessionId", b.sessionID, "blockId", blockID, "err", err)
	}
}

func formatCodexPlanMarkdown(objective string, steps []adapters.PlanStepEvent) string {
	var sb strings.Builder
	if obj := strings.TrimSpace(objective); obj != "" {
		sb.WriteString(obj)
	}
	for _, st := range steps {
		if sb.Len() > 0 {
			sb.WriteByte('\n')
		}
		marker := "[ ]"
		switch strings.ToLower(strings.TrimSpace(st.Status)) {
		case "completed", "done":
			marker = "[x]"
		case "inprogress", "in_progress":
			marker = "[~]"
		}
		sb.WriteString("- " + marker + " " + strings.TrimSpace(st.Title))
	}
	return strings.TrimSpace(sb.String())
}

func sanitizeCodexBlockSuffix(raw string, seq int) string {
	cleaned := strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			return r
		}
		return '_'
	}, strings.TrimSpace(raw))
	if cleaned == "" {
		return fmt.Sprintf("%d", seq)
	}
	if len(cleaned) > 32 {
		return cleaned[:32]
	}
	return cleaned
}

func isCodexPromptDestructive(prompt adapters.ApprovalPrompt) bool {
	if prompt.Kind == "permissions" {
		return true
	}
	lower := strings.ToLower(prompt.Target + " " + prompt.ImpactScope)
	for _, kw := range []string{"rm -rf", "git push --force", "drop table", "delete", "deploy", "publish"} {
		if strings.Contains(lower, kw) {
			return true
		}
	}
	return false
}

func codexApprovalRiskLevel(prompt adapters.ApprovalPrompt, destructive bool) clefpb.RiskLevel {
	if destructive || prompt.Kind == "permissions" {
		return clefpb.RiskLevel_RISK_LEVEL_CRITICAL
	}
	return clefpb.RiskLevel_RISK_LEVEL_HIGH
}

func mapGrantScopeToCodexDecision(scope clefpb.GrantScope) string {
	switch scope {
	case clefpb.GrantScope_GRANT_SCOPE_ONCE:
		return "accept"
	case clefpb.GrantScope_GRANT_SCOPE_PROJECT:
		return "acceptForSession"
	default:
		return "decline"
	}
}
