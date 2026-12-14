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
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func (g *Gateway) shouldUseStructuredAdapter(toolID string) bool {
	if g.toolExecHook != nil || g.adapters == nil {
		return false
	}
	id := strings.ToLower(strings.TrimSpace(toolID))
	return id == "codex" || id == "claude"
}

func (g *Gateway) runStructuredTurn(
	ctx context.Context,
	conn *peerConn,
	sessionID, runID, mainBlockID, toolID, prompt string,
	sendReq *clefpb.SendPromptRequest,
) (parsedCLIOutput, bool, error) {
	turnReq, earlyOut, earlyErr := g.prepareStructuredTurnRequest(sessionID, runID, toolID, prompt, sendReq)
	if earlyErr != nil || earlyOut != nil {
		if earlyOut != nil {
			return *earlyOut, false, earlyErr
		}
		return parsedCLIOutput{}, false, earlyErr
	}

	bridge := newStructuredStreamBridge(
		g,
		ctx,
		conn,
		sessionID,
		resolveCodexTurnProjectID(g, sessionID, sendReq.GetProjectId()),
		runID,
		toolID,
		sendReq.GetModel(),
		mainBlockID,
	)

	res, runErr := g.adapters.RunTurn(ctx, turnReq, bridge.handleEvent)
	bridge.finish()
	usage := buildStructuredContextUsage(toolID, res, sendReq.GetModel())
	text := res.Text
	emittedErr := bridge.didEmitError()
	if text == "" && runErr != nil && !emittedErr {
		text = runErr.Error()
	}
	return parsedCLIOutput{Text: text, Usage: usage}, bridge.didStreamText() || emittedErr, runErr
}

func (g *Gateway) prepareStructuredTurnRequest(
	sessionID, runID, toolID, prompt string,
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
	binPath := g.resolveToolBinary(toolID)
	if binPath == "" {
		return adapters.TurnRequest{}, &parsedCLIOutput{
			Text: fmt.Sprintf("Tool %q is not installed yet. Open Settings -> Safety & Isolation to enable host discovery or set a custom path.", toolID),
		}, nil
	}

	ep, baseMCPs := g.prepareComputerUseForRun()
	systemPrompt, mcpServers, mountedEnv := g.resolveMountedRunContext(sendReq.GetMountedSkills(), sendReq.GetMountedMcps(), baseMCPs)
	if profilePrompt := g.resolveSessionAgentProfilePrompt(sessionID); profilePrompt != "" {
		systemPrompt = combinePromptSections(profilePrompt, systemPrompt)
	}
	systemPrompt = appendBuiltinA2UISkillPrompt(systemPrompt)
	coordCfg, systemPrompt, mcpServers := g.mergeCoordinatorForRun(sessionID, toolID, systemPrompt, mcpServers)

	prep, err := isolation.PrepareEphemeralRun(isolation.AgentRunSpec{
		RunID:        runID,
		SolirHome:    layout.Root,
		CLI:          toolID,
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
	envUnset := g.applyMaasRunBinding(layout.Root, toolID, sendReq.GetModel(), envOverlay, &extraArgs)

	if authMsg, ok := checkStructuredToolAuthReady(toolID, layout.ProfileHome(snap.ActiveProfileID), envOverlay); !ok {
		return adapters.TurnRequest{}, &parsedCLIOutput{Text: authMsg}, fmt.Errorf("%s sandbox authentication required", toolID)
	}

	workDir := g.resolveRunWorkDir(sessionID, sendReq.GetProjectId())
	execGrants := g.buildCodexExecGrants(snap.PathGrants, attachments, binPath, layout.Root, coordCfg.IsMainChat)
	userPrompt := g.buildStructuredUserPrompt(sessionID, runID, toolID, prompt, attachments)
	isolationKey := computeCodexWorkerIsolationKey(
		snap.ActiveProfileID,
		coordCfg,
		envOverlay["CODEX_HOME"],
		extraArgs,
		execGrants,
	)

	return adapters.TurnRequest{
		SessionID:          sessionID,
		RunID:              runID,
		ToolID:             toolID,
		BinaryPath:         binPath,
		WorkDir:            workDir,
		Prompt:             userPrompt,
		Model:              sendReq.GetModel(),
		Effort:             sendReq.GetEffort(),
		CollaborationMode:  sendReq.GetCollaborationMode(),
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

func (g *Gateway) buildStructuredUserPrompt(sessionID, runID, toolID, prompt string, attachments []string) string {
	userPrompt := appendAttachmentsToPrompt(prompt, attachments)
	if (strings.EqualFold(toolID, "codex") || strings.EqualFold(toolID, "claude")) && g.adapters.HasThread(sessionID) {
		return userPrompt
	}
	history := g.buildRecentSessionHistoryContext(sessionID, runID)
	if history == "" {
		return userPrompt
	}
	return history + "\n\n[Current User Request]\n" + userPrompt
}

func checkStructuredToolAuthReady(toolID, profileHome string, envOverlay map[string]string) (string, bool) {
	if !strings.EqualFold(toolID, "codex") {
		return "", true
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
) string {
	h := sha256.New()
	writeHashParts(h, "profile", profileID)
	writeHashParts(h, "codexHome", codexHome)
	writeHashParts(h, "coordSock", coordCfg.SocketPath)
	writeHashParts(h, "coordSess", coordCfg.SessionID)
	writeHashParts(h, "readOnly", fmt.Sprintf("%t", coordCfg.IsMainChat))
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

func buildStructuredContextUsage(toolID string, res adapters.TurnResult, fallbackModel string) *clefpb.ContextUsage {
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
		window = tools.ContextWindowForModel(toolID, model)
	}
	return &clefpb.ContextUsage{
		InputTokens:   res.InputTokens,
		CachedTokens:  res.CacheReadTokens,
		OutputTokens:  res.OutputTokens,
		TotalTokens:   total,
		ContextWindow: window,
		Model:         model,
		Cli:           toolID,
		Source:        "reported",
	}
}

func (b *structuredStreamBridge) spawnApprovalHandler(prompt adapters.ApprovalPrompt) {
	b.approvalWG.Add(1)
	go func() {
		defer b.approvalWG.Done()
		decision := b.resolveCodexApproval(prompt)
		if err := b.gw.adapters.RespondApproval(b.sessionID, prompt.RequestID, decision); err != nil {
			slog.Debug("codex respond approval skipped", "sessionId", b.sessionID, "requestId", prompt.RequestID, "err", err)
		}
	}()
}

func (b *structuredStreamBridge) spawnUserInputHandler(prompt adapters.UserInputPrompt) {
	b.approvalWG.Add(1)
	go func() {
		defer b.approvalWG.Done()
		answers := b.resolveCodexUserInput(prompt)
		if err := b.gw.adapters.RespondUserInput(b.sessionID, prompt.RequestID, answers); err != nil {
			slog.Debug("codex respond user input skipped", "sessionId", b.sessionID, "requestId", prompt.RequestID, "err", err)
		}
	}()
}

func (b *structuredStreamBridge) resolveCodexUserInput(prompt adapters.UserInputPrompt) map[string][]string {
	pbQuestions := make([]*clefpb.UserInputQuestion, 0, len(prompt.Questions))
	for _, q := range prompt.Questions {
		opts := make([]*clefpb.UserInputOption, 0, len(q.Options))
		for _, o := range q.Options {
			opts = append(opts, &clefpb.UserInputOption{
				Label:       o.Label,
				Description: o.Description,
			})
		}
		pbQuestions = append(pbQuestions, &clefpb.UserInputQuestion{
			Id:         q.ID,
			Header:     q.Header,
			Question:   q.Question,
			AllowOther: q.AllowOther,
			MaskInput:  q.MaskInput,
			Options:    opts,
		})
	}
	reply, err := b.gw.RequestUserInput(b.ctx, b.conn, &clefpb.UserInputRequest{
		RequestId: prompt.RequestID,
		SessionId: b.sessionID,
		RunId:     b.runID,
		Questions: pbQuestions,
	})
	if err != nil || reply.GetDismissed() {
		return map[string][]string{}
	}
	answers := make(map[string][]string, len(reply.GetAnswers()))
	for qID, ans := range reply.GetAnswers() {
		if ans == nil {
			continue
		}
		answers[qID] = append([]string(nil), ans.GetAnswers()...)
	}
	return answers
}

func (b *structuredStreamBridge) evaluateCodexGuardian(prompt adapters.ApprovalPrompt, destructive bool) (string, bool) {
	if b.gw.guardian == nil {
		return "", false
	}
	receipt, err := b.gw.guardian.Evaluate(auth.GuardianActionInput{
		SessionID:      b.sessionID,
		ProjectID:      b.projectID,
		ActionKind:     fallbackStr(b.toolID, "agent") + "_" + fallbackStr(prompt.Kind, "command_execution"),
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

func (b *structuredStreamBridge) resolveCodexApproval(prompt adapters.ApprovalPrompt) string {
	destructive := isCodexPromptDestructive(prompt)
	if decision, handled := b.evaluateCodexGuardian(prompt, destructive); handled {
		return decision
	}

	b.gw.setSessionRunStatus(b.sessionID, "waiting_approval")
	defer b.gw.setSessionRunStatus(b.sessionID, "running")

	reply, _, err := b.gw.RequestApproval(b.ctx, b.conn, &clefpb.ApprovalRequest{
		ApprovalId:              fmt.Sprintf("ap-%s-%s-%s", fallbackStr(b.toolID, "agent"), b.runID, sanitizeCodexBlockSuffix(prompt.RequestID, 0)),
		RunId:                   b.runID,
		SessionId:               b.sessionID,
		ProjectId:               b.projectID,
		Kind:                    clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:               codexApprovalRiskLevel(prompt, destructive),
		TargetResource:          prompt.Target,
		ImpactScope:             fallbackStr(prompt.ImpactScope, "Agent action requires approval"),
		AllowRememberForProject: !destructive,
	})
	if err != nil {
		return "decline"
	}
	return mapGrantScopeToCodexDecision(reply.GetGrantScope())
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
