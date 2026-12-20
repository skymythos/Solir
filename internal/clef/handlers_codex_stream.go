package clef

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/computeruse"
	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

const maxRateLimitFailoverRetries = 3

func (g *Gateway) shouldUseStructuredAdapter(toolID string) bool {
	if g.toolExecHook != nil || g.adapters == nil {
		return false
	}
	return g.adapters.TierForTool(toolID) == adapters.TierStructured
}

func (g *Gateway) runStructuredTurn(
	ctx context.Context,
	conn *peerConn,
	sessionID, runID, mainBlockID, toolID, prompt string,
	sendReq *clefpb.SendPromptRequest,
) (parsedCLIOutput, bool, error) {
	projectID := resolveCodexTurnProjectID(g, sessionID, sendReq.GetProjectId())
	for attempt := 0; attempt <= maxRateLimitFailoverRetries; attempt++ {
		attemptBlockID := structuredAttemptBlockID(mainBlockID, attempt)
		out, streamed, profileID, runErr := g.executeStructuredAttempt(
			ctx, conn, sessionID, projectID, runID, attemptBlockID, toolID, prompt, sendReq,
		)
		rl, isRL := adapters.IsRateLimitError(runErr)
		if !isRL {
			return out, streamed, runErr
		}
		if !g.handleRateLimitFailover(sessionID, toolID, profileID, rl, attempt < maxRateLimitFailoverRetries) {
			return out, streamed, runErr
		}
	}
	return parsedCLIOutput{}, false, errors.New("rate limit failover retries exhausted")
}

func structuredAttemptBlockID(mainBlockID string, attempt int) string {
	if attempt <= 0 {
		return mainBlockID
	}
	return fmt.Sprintf("%s-retry-%d", mainBlockID, attempt)
}

func (g *Gateway) executeStructuredAttempt(
	ctx context.Context,
	conn *peerConn,
	sessionID, projectID, runID, mainBlockID, toolID, prompt string,
	sendReq *clefpb.SendPromptRequest,
) (parsedCLIOutput, bool, string, error) {
	turnReq, earlyOut, earlyErr := g.prepareStructuredTurnRequest(ctx, sessionID, runID, toolID, prompt, sendReq)
	if earlyErr != nil || earlyOut != nil {
		if earlyOut != nil {
			return *earlyOut, false, turnReq.ExecSpecBase.ProfileID, earlyErr
		}
		return parsedCLIOutput{}, false, turnReq.ExecSpecBase.ProfileID, earlyErr
	}

	bridge := newStructuredStreamBridge(
		g,
		ctx,
		conn,
		sessionID,
		projectID,
		runID,
		toolID,
		sendReq.GetModel(),
		mainBlockID,
	)

	res, runErr := g.adapters.RunTurn(ctx, turnReq, bridge.handleEvent)
	bridge.finish()
	profileID := fallbackStr(turnReq.ExecSpecBase.ProfileID, "default")
	g.maybeInvalidateAgyAuthOnError(toolID, profileID, res.Text, runErr)
	usage := buildStructuredContextUsage(toolID, res, sendReq.GetModel())
	text := res.Text
	emittedErr := bridge.didEmitError()
	if text == "" && runErr != nil && !emittedErr {
		text = runErr.Error()
	}
	return parsedCLIOutput{Text: text, Usage: usage}, bridge.didStreamText() || emittedErr, profileID, runErr
}

func (g *Gateway) handleRateLimitFailover(
	sessionID, toolID, profileID string,
	rl *adapters.RateLimitError,
	retriesRemaining bool,
) bool {
	if g.cfg.Policy == nil || rl == nil {
		return false
	}
	normTool := strings.ToLower(strings.TrimSpace(toolID))
	exhaustedID := fallbackStr(profileID, g.activeSandboxProfileID())
	nowUnix := time.Now().UTC().Unix()
	snap := g.cfg.Policy.Snapshot()
	resetAtUnix := resolveRateLimitResetUnix(nowUnix, rl, snap.DefaultCooldownSeconds)
	scrubbedMsg := g.scrubber.ScrubString(rl.RawMessage)

	if err := g.cfg.Policy.MarkProfileCooldown(exhaustedID, resetAtUnix, scrubbedMsg); err != nil {
		slog.Debug("mark profile cooldown skipped", "profileId", exhaustedID, "err", err)
	}
	exhaustedName := exhaustedID
	if meta, ok := g.cfg.Policy.ProfileByID(exhaustedID); ok && meta.Name != "" {
		exhaustedName = meta.Name
	}

	nextMeta, hasCandidate := g.selectHealthyFailoverProfile(normTool, exhaustedID, nowUnix)
	updatedSnap := g.cfg.Policy.Snapshot()
	autoSwitchEnabled := updatedSnap.AutoSwitchByTool[normTool]
	autoSwitched := autoSwitchEnabled && hasCandidate && retriesRemaining

	notice := &clefpb.RateLimitHitNotice{
		SessionId:            sessionID,
		ToolId:               normTool,
		ExhaustedProfileId:   exhaustedID,
		ExhaustedProfileName: exhaustedName,
		ResetAtUnix:          resetAtUnix,
		AutoSwitchEnabled:    autoSwitchEnabled,
		AutoSwitched:         autoSwitched,
		Message:              scrubbedMsg,
	}
	if hasCandidate {
		notice.NextCandidateProfileId = nextMeta.ID
		notice.NextCandidateProfileName = nextMeta.Name
	}
	g.publishSandboxSettingsUpdate()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_RATE_LIMIT_HIT, sessionID, notice)
	if !autoSwitched {
		return false
	}

	if g.adapters != nil {
		g.adapters.DropSession(sessionID)
	}
	if updatedSess, ok := g.setSessionSandboxProfile(sessionID, nextMeta.ID); ok {
		g.savePersistedState()
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sessionID, updatedSess)
	}
	return true
}

func (g *Gateway) selectHealthyFailoverProfile(toolID, excludeProfileID string, nowUnix int64) (sandbox.ProfileMeta, bool) {
	layout, err := g.cfg.Policy.Layout()
	requiresAuth := sandbox.HasAuthSpecForTool(toolID)
	isAuth := func(candidateID string) bool {
		if !requiresAuth {
			return true
		}
		if err != nil || layout == nil {
			return false
		}
		return layout.HasProfileAuth(candidateID, toolID)
	}
	return g.cfg.Policy.SelectNextHealthyProfile(toolID, excludeProfileID, nowUnix, isAuth)
}

func resolveRateLimitResetUnix(nowUnix int64, rl *adapters.RateLimitError, defaultCooldownSec int) int64 {
	if rl != nil && rl.ResetAtUnix > nowUnix {
		return rl.ResetAtUnix
	}
	if rl != nil && rl.RetryAfter > 0 {
		secs := max(int64(rl.RetryAfter/time.Second), int64(1))
		return nowUnix + secs
	}
	cooldown := defaultCooldownSec
	if cooldown <= 0 {
		cooldown = sandbox.DefaultProfileCooldownSeconds
	}
	return nowUnix + int64(cooldown)
}

func (g *Gateway) maybeInvalidateAgyAuthOnError(toolID, profileID, resText string, runErr error) {
	if runErr == nil || !strings.EqualFold(toolID, "agy") {
		return
	}
	errText := runErr.Error() + " " + resText
	if !strings.Contains(errText, "Authentication required") && !strings.Contains(errText, "not logged into Antigravity") {
		return
	}
	if layout, err := g.cfg.Policy.Layout(); err == nil && layout != nil {
		invalidateAgyAuthMarker(layout.ProfileHome(fallbackStr(profileID, g.activeSandboxProfileID())))
	}
}

func (g *Gateway) prepareStructuredTurnRequest(
	ctx context.Context,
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
		return adapters.TurnRequest{}, &parsedCLIOutput{Text: g.missingToolMessage(toolID)}, nil
	}

	ep, coordCfg, prep, mountedEnv, mountedGrants, systemPrompt, err := g.prepareStructuredEphemeralRun(sessionID, runID, toolID, layout.Root, sendReq)
	if err != nil {
		return adapters.TurnRequest{}, nil, err
	}

	snap := g.cfg.Policy.Snapshot()
	profileID := g.resolveSessionSandboxProfileID(sessionID, snap)
	extraArgs := append([]string(nil), prep.CLIArgs...)
	envOverlay := buildToolEnvOverlay(prep.EnvOverlay, ep, g.RuntimeSecrets(), mountedEnv)
	g.attachToolRelayEnv(sessionID, envOverlay)
	if coordCfg.Token != "" {
		envOverlay["SOLIR_COORDINATOR_TOKEN"] = coordCfg.Token
	}
	envUnset := g.applyMaasRunBinding(layout.Root, toolID, sendReq.GetModel(), envOverlay, &extraArgs)

	workDir := g.resolveRunWorkDir(sessionID, sendReq.GetProjectId())
	if authMsg, ok := g.checkStructuredToolAuthReady(ctx, sessionID, profileID, toolID, binPath, workDir, envOverlay, layout, snap); !ok {
		return adapters.TurnRequest{}, &parsedCLIOutput{Text: authMsg}, fmt.Errorf("%s sandbox authentication required", toolID)
	}

	baseGrants := append(append([]sandbox.PathGrant(nil), snap.PathGrants...), mountedGrants...)
	execGrants := g.buildCodexExecGrants(baseGrants, attachments, binPath, layout.Root, coordCfg.IsMainChat)
	userPrompt := g.buildStructuredUserPrompt(sessionID, runID, prompt, attachments)
	isolationKey := computeCodexWorkerIsolationKey(profileID, coordCfg, envOverlay["CODEX_HOME"], extraArgs, execGrants, g.pluginToolsRevision())
	permMode := g.currentPermissionMode()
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
		PermissionMode:     structuredPermissionModeName(permMode),
		SystemPrompt:       systemPrompt,
		WorkerIsolationKey: isolationKey,
		ExtraArgs:          extraArgs,
		Attachments:        attachments,
		MCPServers:         prep.TypedMCPServers,
		ApprovalPolicy:     codexApprovalPolicyForMode(permMode),
		ReadOnly:           coordCfg.IsMainChat,
		Env:                envOverlay,
		EnvUnset:           envUnset,
		ScrubFunc:          g.scrubber.ScrubString,
		ExecSpecBase: sandbox.ExecSpec{
			ProfileID:         profileID,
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

func (g *Gateway) prepareStructuredEphemeralRun(
	sessionID, runID, toolID, layoutRoot string,
	sendReq *clefpb.SendPromptRequest,
) (computeruse.Endpoint, coordRunConfig, *isolation.PreparedRun, map[string]string, []sandbox.PathGrant, string, error) {
	ep, baseMCPs := g.prepareComputerUseForRun()
	systemPrompt, mcpServers, mountedEnv, mountedGrants := g.resolveMountedRunContextWithGrants(sendReq.GetMountedSkills(), sendReq.GetMountedMcps(), baseMCPs)
	if profilePrompt := g.resolveSessionAgentProfilePrompt(sessionID); profilePrompt != "" {
		systemPrompt = combinePromptSections(profilePrompt, systemPrompt)
	}
	systemPrompt = appendBuiltinA2UISkillPrompt(systemPrompt)
	coordCfg, systemPrompt, mcpServers := g.mergeCoordinatorForRun(sessionID, toolID, systemPrompt, mcpServers)

	prep, err := isolation.PrepareEphemeralRun(isolation.AgentRunSpec{
		RunID:        runID,
		SolirHome:    layoutRoot,
		CLI:          toolID,
		MCPServers:   mcpServers,
		SystemPrompt: systemPrompt,
	})
	return ep, coordCfg, prep, mountedEnv, mountedGrants, systemPrompt, err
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

func (g *Gateway) missingToolMessage(toolID string) string {
	if strings.EqualFold(toolID, "agy") && g.cfg.Tools != nil {
		for _, entry := range g.cfg.Tools.List().Tools {
			if entry.ID == "agy" && entry.Source == tools.SourceDesktopBridge {
				return "Antigravity Desktop was detected, but Tier-1 ACP requires the sandboxed agy binary. Open Settings -> Safety & Isolation and click Install Sandboxed agy."
			}
		}
	}
	return fmt.Sprintf("Tool %q is not installed yet. Open Settings -> Safety & Isolation to enable host discovery or set a custom path.", toolID)
}

func (g *Gateway) buildStructuredUserPrompt(sessionID, runID, prompt string, attachments []string) string {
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

func (g *Gateway) checkStructuredToolAuthReady(
	ctx context.Context,
	sessionID, profileID, toolID, binPath, workDir string,
	envOverlay map[string]string,
	layout *sandbox.SandboxLayout,
	snap sandbox.PersistedPolicy,
) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(toolID)) {
	case "codex":
		return g.ensureCodexSandboxAuthReady(layout.ProfileHome(profileID), envOverlay)
	case "agy":
		return g.checkAgySandboxAuth(ctx, sessionID, profileID, binPath, workDir, envOverlay, layout, snap)
	default:
		return "", true
	}
}

func structuredPermissionModeName(mode clefpb.PermissionMode) string {
	switch mode {
	case clefpb.PermissionMode_PERMISSION_MODE_STRICT:
		return "strict"
	case clefpb.PermissionMode_PERMISSION_MODE_AUTO:
		return "auto"
	default:
		return "standard"
	}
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
		InputTokens:      res.InputTokens,
		CachedTokens:     res.CacheReadTokens,
		CacheWriteTokens: res.CacheWriteTokens,
		OutputTokens:     res.OutputTokens,
		TotalTokens:      total,
		ContextWindow:    window,
		Model:            model,
		Cli:              toolID,
		Source:           "reported",
		CostUsd:          res.CostUSD,
	}
}

func (b *structuredStreamBridge) spawnApprovalHandler(prompt adapters.ApprovalPrompt) {
	b.approvalWG.Go(func() {
		decision := b.resolveCodexApproval(prompt)
		if err := b.gw.adapters.RespondApproval(b.sessionID, prompt.RequestID, decision); err != nil {
			slog.Debug("codex respond approval skipped", "sessionId", b.sessionID, "requestId", prompt.RequestID, "err", err)
		}
	})
}

func (b *structuredStreamBridge) spawnUserInputHandler(prompt adapters.UserInputPrompt) {
	b.approvalWG.Go(func() {
		answers := b.resolveCodexUserInput(prompt)
		if err := b.gw.adapters.RespondUserInput(b.sessionID, prompt.RequestID, answers); err != nil {
			slog.Debug("codex respond user input skipped", "sessionId", b.sessionID, "requestId", prompt.RequestID, "err", err)
		}
	})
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

func mapApprovalPromptToGuardianAction(prompt adapters.ApprovalPrompt) string {
	kind := strings.ToLower(strings.TrimSpace(prompt.Kind))
	switch kind {
	case "read", "search", "workspace_read":
		return "workspace_read"
	case "file_change", "edit", "write", "workspace_write":
		return "workspace_write"
	case "":
		return "command_execution"
	default:
		return kind
	}
}

func peerTransportName(conn *peerConn) string {
	if conn == nil {
		return "unpaired"
	}
	if isLocalIPCTransport(conn.peer.Transport) {
		return "unix-socket"
	}
	if conn.peer.Transport == "iroh-p2p" && strings.TrimSpace(conn.peer.DevicePubKeyHex) != "" {
		return "paired-p2p"
	}
	return "unpaired"
}

func isApprovalTargetProtected(actionKind, target, userHome string) bool {
	if actionKind != "workspace_read" && actionKind != "workspace_write" {
		return false
	}
	trimmed := strings.TrimSpace(target)
	if trimmed == "" || trimmed == "." {
		return false
	}
	return sandbox.ValidateGrantPath(trimmed, userHome) != nil
}

func (b *structuredStreamBridge) evaluateCodexGuardian(prompt adapters.ApprovalPrompt, destructive bool) (string, bool) {
	if b.gw.guardian == nil {
		return "", false
	}
	actionKind := mapApprovalPromptToGuardianAction(prompt)
	receipt, ok := b.gw.recordGuardianEvaluation(auth.GuardianActionInput{
		SessionID:      b.sessionID,
		ProjectID:      b.projectID,
		ActionKind:     actionKind,
		TargetResource: prompt.Target,
		Command:        prompt.Target,
		Transport:      peerTransportName(b.conn),
		ProtectedPath:  isApprovalTargetProtected(actionKind, prompt.Target, b.gw.cfg.UserHome),
		Destructive:    destructive,
	})
	if !ok {
		return "", false
	}
	if receipt.Decision == auth.GuardianAllowLowRisk {
		return "accept", true
	}
	if receipt.Decision == auth.GuardianDeny {
		return "decline", true
	}
	return "", false
}

func (b *structuredStreamBridge) resolveCodexApproval(prompt adapters.ApprovalPrompt) string {
	matchTarget := fallbackStr(prompt.Target, prompt.Kind)
	if blocked, _ := b.gw.dispatchHook(
		b.ctx,
		b.projectID,
		b.sessionID,
		clefpb.HookEventKind_HOOK_EVENT_KIND_PERMISSION_REQUEST,
		matchTarget,
		map[string]any{
			"requestId":   prompt.RequestID,
			"kind":        prompt.Kind,
			"target":      prompt.Target,
			"impactScope": prompt.ImpactScope,
			"toolId":      b.toolID,
		},
	); blocked {
		return "decline"
	}

	destructive := isCodexPromptDestructive(prompt)
	if decision, handled := b.evaluateCodexGuardian(prompt, destructive); handled {
		return decision
	}

	b.gw.setSessionRunStatus(b.sessionID, "waiting_approval")
	defer b.gw.setSessionRunStatus(b.sessionID, "running")

	reply, _, err := b.gw.RequestApproval(withPermissionHookDispatched(b.ctx), b.conn, &clefpb.ApprovalRequest{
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
