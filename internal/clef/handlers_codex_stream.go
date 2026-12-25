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
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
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
	runID, mainBlockID string,
	sendReq *clefpb.SendPromptRequest,
) (parsedCLIOutput, bool, error) {
	sessionID, toolID := sendReq.GetSessionId(), sendReq.GetToolId()
	projectID := g.sessionSnapshot(sessionID).GetProjectId()
	for attempt := 0; attempt <= maxRateLimitFailoverRetries; attempt++ {
		attemptBlockID := structuredAttemptBlockID(mainBlockID, attempt)
		out, streamed, profileID, runErr := g.executeStructuredAttempt(
			ctx, conn, projectID, runID, attemptBlockID, sendReq,
		)
		rl, isRL := adapters.IsRateLimitError(runErr)
		if !isRL {
			return out, streamed, runErr
		}
		if !g.handleRateLimitFailover(sessionID, toolID, profileID, rl, sendReq.GetWorkspaceMode() == "" && attempt < maxRateLimitFailoverRetries) {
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
	projectID, runID, mainBlockID string,
	sendReq *clefpb.SendPromptRequest,
) (parsedCLIOutput, bool, string, error) {
	sessionID, toolID := sendReq.GetSessionId(), sendReq.GetToolId()
	turnReq, err := g.prepareTurnRequest(ctx, runID, sendReq)
	if err != nil {
		return parsedCLIOutput{Text: g.scrubber.ScrubString(err.Error())}, false, "", err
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

	authority, _ := ctx.Value(agentRunKey{}).(agentRun)
	bridge.agentMode = authority.mode
	bridge.workDir = turnReq.WorkDir
	bridge.readOnly = turnReq.ReadOnly || sendReq.GetWorkspaceMode() != "write"
	res, runErr := g.adapters.RunTurn(ctx, turnReq, bridge.handleEvent)
	if runErr == nil && res.Thread != nil {
		g.recordNativeThread(sessionID, runID, res.Thread)
	}
	if runErr == nil && turnReq.Prediction != adapters.PredictionOff && res.Predict != nil {
		g.offerPrediction(sendReq, runID, res.Predict)
	}
	bridge.finish()
	profileID := fallbackStr(turnReq.ExecSpecBase.ProfileID, "default")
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
	if toolID == "agy" {
		return sandbox.ProfileMeta{}, false
	}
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

func scopeClaudeTools(ctx context.Context, req *clefpb.SendPromptRequest, args []string) []string {
	if req.GetToolId() != "claude" {
		return args
	}
	switch req.GetWorkspaceMode() {
	case "discuss":
		return append(args, "--tools", "")
	case "write":
		if ctx.Value(batchEditKey{}) == true {
			return append(args, "--tools", "Read,Glob,Grep,Edit,Write")
		}
	}
	return args
}

func (g *Gateway) turnFiles(req *clefpb.SendPromptRequest) (*sandbox.SandboxLayout, stagedAttachments, error) {
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		return nil, stagedAttachments{}, err
	}
	attachments, err := g.resolveValidatedAttachments(req.GetSessionId(), req.GetAttachments(), layout)
	return layout, attachments, err
}

func (g *Gateway) prepareTurnRequest(
	ctx context.Context,
	runID string, sendReq *clefpb.SendPromptRequest,
) (adapters.TurnRequest, error) {
	sessionID, toolID := sendReq.GetSessionId(), sendReq.GetToolId()
	layout, attachments, err := g.turnFiles(sendReq)
	if err != nil {
		return adapters.TurnRequest{}, err
	}
	entry := g.resolveToolEntry(toolID)
	binPath := entry.BinaryPath
	if binPath == "" {
		return adapters.TurnRequest{}, errors.New(g.missingToolMessage(toolID))
	}

	ep, systemPrompt, mcpServers, mountedEnv, coordCfg, mountedGrants, err := g.turnContext(sendReq)
	if err != nil {
		return adapters.TurnRequest{}, err
	}
	prep, err := isolation.PrepareEphemeralRun(isolation.AgentRunSpec{
		RunID:        runID,
		SolirHome:    layout.Root,
		CLI:          toolID,
		MCPServers:   mcpServers,
		SystemPrompt: systemPrompt,
	})
	if err != nil {
		return adapters.TurnRequest{}, err
	}

	snap := g.cfg.Policy.Snapshot()
	profileID := g.resolveSessionSandboxProfileID(sessionID, snap)
	layout = layout.ForTool(toolID)
	extraArgs := append([]string(nil), prep.CLIArgs...)
	envOverlay := g.turnEnvironment(sendReq, prep.EnvOverlay, ep, mountedEnv, coordCfg)
	binding := g.turnBinding(layout, profileID, prep.RunDir, sendReq)
	envUnset, err := applyMaasRunBinding(binding, envOverlay, &extraArgs)
	if err != nil {
		return adapters.TurnRequest{}, err
	}

	workDir, readOnly, dirErr := g.turnDirectory(layout, sendReq)
	if dirErr != nil {
		return adapters.TurnRequest{}, dirErr
	}
	extraArgs = scopeClaudeTools(ctx, sendReq, extraArgs)
	model, err := applyMagpieBinding(toolID, binding.RuntimeModel(sendReq.GetModel()), envOverlay, &extraArgs)
	if err != nil {
		return adapters.TurnRequest{}, err
	}
	if authMsg, ok := g.checkToolAuthReady(ctx, sessionID, profileID, toolID, binPath, workDir, envOverlay, layout); !ok {
		return adapters.TurnRequest{}, errors.New(authMsg)
	}

	execGrants := append(threadGrants(prep.RunDir, attachments.paths), mountedGrants...)
	permMode := g.currentPermissionMode()
	turn := adapters.TurnRequest{
		Prediction:         g.predictionForTurn(ctx, sendReq, entry),
		SessionID:          sessionID,
		RunID:              runID,
		ToolID:             toolID,
		BinaryPath:         binPath,
		WorkDir:            workDir,
		Model:              model,
		Effort:             sendReq.GetEffort(),
		CollaborationMode:  sendReq.GetCollaborationMode(),
		PermissionMode:     structuredPermissionModeName(permMode),
		SystemPrompt:       systemPrompt,
		GeneratedImageHome: fallbackStr(envOverlay["CODEX_HOME"], filepath.Join(layout.ProfileHome(profileID), ".codex")),
		WorkerIsolationKey: computeCodexWorkerIsolationKey(layout.ProfileHome(profileID), coordCfg, envOverlay["CODEX_HOME"], extraArgs, execGrants, g.pluginToolsRevision()),
		ExtraArgs:          extraArgs,
		Attachments:        attachments.paths,
		Images:             attachments.images,
		PathOnlyImage:      attachments.unsupportedImage || (attachments.localImage && g.adapters.Capabilities(toolID).LocalImageInput != adapters.Native),
		MCPServers:         prep.TypedMCPServers,
		ApprovalPolicy:     turnApprovalPolicy(permMode, sendReq),
		ReadOnly:           readOnly,
		Env:                envOverlay,
		EnvUnset:           envUnset,
		ScrubFunc:          g.scrubber.ScrubString,
		ExecSpecBase: sandbox.ExecSpec{
			ProfileID:         profileID,
			ReadOnlyWorkDir:   readOnly,
			Layout:            layout,
			UserHome:          g.cfg.UserHome,
			Grants:            execGrants,
			ProxyURL:          g.ProxyURL(),
			ComputerUseSocket: ep.SocketPath,
			ComputerUseBinary: ep.BinaryPath,
			CoordinatorSocket: coordCfg.SocketPath,
			CoordinatorBinary: coordCfg.BinaryPath,
		},
	}
	return g.finishTurnRequest(ctx, sendReq, turn, prep, snap)
}

func (g *Gateway) turnBinding(layout *sandbox.SandboxLayout, profile, runDir string, req *clefpb.SendPromptRequest) isolation.MaaSBindingSpec {
	spec := g.buildMaasBindingSpec(layout.Root, req.GetToolId(), req.GetModel())
	if spec.CLI == "dsh" {
		spec.SandboxRoot, spec.RunDir = layout.ProfileHome(profile), runDir
	}
	return spec
}

func (g *Gateway) finishTurnRequest(ctx context.Context, sendReq *clefpb.SendPromptRequest, turn adapters.TurnRequest, prep *isolation.PreparedRun, snap sandbox.PersistedPolicy) (adapters.TurnRequest, error) {
	memory, err := g.turnMemory(sendReq)
	if err != nil {
		return adapters.TurnRequest{}, err
	}
	turn.MemoryPreferences = memory
	g.configureAgentTurn(ctx, sendReq, &turn)
	scopeAntigravityWorker(&turn, prep, sendReq.GetWorkspaceMode(), snap)
	g.ensureNativeScope(sendReq, &turn)
	g.configureContinuation(sendReq, &turn, snap)
	turn.Prompt = g.promptForTurn(sendReq, &turn)
	return turn, nil
}

func scopeAntigravityWorker(turn *adapters.TurnRequest, prep *isolation.PreparedRun, mode string, snap sandbox.PersistedPolicy) {
	if turn.ToolID != "agy" || mode == "" {
		return
	}
	if slices.ContainsFunc(snap.PathGrants, func(grant sandbox.PathGrant) bool { return grant.Scope == sandbox.ScopeOnce }) {
		return
	}
	if !emptyAgentConfig(turn, prep) {
		return
	}
	spec := &turn.ExecSpecBase
	if len(spec.Grants) != 1 || spec.Grants[0].Path != prep.RunDir || spec.CoordinatorSocket != "" || spec.ComputerUseSocket != "" {
		return
	}
	delete(turn.Env, "SOLIR_EPHEMERAL_RUN_DIR")
	spec.Grants = nil
	identity := []string{turn.SessionID, turn.BinaryPath, turn.PermissionMode, mode, fmt.Sprint(turn.ReadOnly), spec.ProxyURL, spec.Layout.ProfileHome(spec.ProfileID)}
	key := sha256.Sum256(fmt.Appendf(nil, "%q:%#v", identity, snap.PathGrants))
	turn.WorkerIsolationKey = hex.EncodeToString(key[:])
}

func emptyAgentConfig(turn *adapters.TurnRequest, prep *isolation.PreparedRun) bool {
	if prep.SettingsPath != "" || prep.MCPPath != "" || len(turn.Attachments) > 0 || len(turn.ExtraArgs) > 0 {
		return false
	}
	return len(turn.Env) == 1 && turn.Env["SOLIR_EPHEMERAL_RUN_DIR"] == prep.RunDir && len(turn.EnvUnset) == 0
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

func (g *Gateway) checkToolAuthReady(
	ctx context.Context,
	sessionID, profileID, toolID, binPath, workDir string,
	envOverlay map[string]string,
	layout *sandbox.SandboxLayout,
) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(toolID)) {
	case "codex":
		return checkCodexSandboxAuthReady(layout.ProfileHome(profileID), envOverlay)
	case "agy":
		return g.checkAgySandboxAuth(ctx, sessionID, profileID, binPath, workDir, envOverlay, layout)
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

func computeCodexWorkerIsolationKey(
	profileID string,
	coordCfg coordRunConfig,
	codexHome string,
	extraArgs []string,
	grants []sandbox.PathGrant, rev uint64,
) string {
	h := sha256.New()
	writeHashParts(h, "pluginToolsRev", fmt.Sprint(rev))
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
			Id:          q.ID,
			Header:      q.Header,
			Question:    q.Question,
			AllowOther:  q.AllowOther,
			MaskInput:   q.MaskInput,
			MultiSelect: q.MultiSelect,
			Options:     opts,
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

func (b *structuredStreamBridge) delegatedDispatch(prompt adapters.ApprovalPrompt) bool {
	if !prompt.CoordinatorDispatch || b.toolID != "agy" || b.conn == nil || !isLocalIPCTransport(b.conn.peer.Transport) {
		return false
	}
	if b.runID == "" || b.gw.dispatchRun(b.sessionID) != b.runID || b.gw.currentPermissionMode() == clefpb.PermissionMode_PERMISSION_MODE_STRICT {
		return false
	}
	return b.gw.authorizeCoordinatorSessionScope(b.projectID, b.sessionID, "project_dispatch_thread") == nil
}

func (b *structuredStreamBridge) evaluateCodexGuardian(prompt adapters.ApprovalPrompt, destructive bool) (string, bool) {
	if b.gw.guardian == nil {
		return "", false
	}
	actionKind := mapApprovalPromptToGuardianAction(prompt)
	receipt, ok := b.gw.recordGuardianEvaluation(auth.GuardianActionInput{
		AgentMode: b.agentMode, WorkspaceBound: b.withinAgentScope(actionKind, prompt),
		DelegatedDispatch: b.delegatedDispatch(prompt),
		SessionID:         b.sessionID,
		ProjectID:         b.projectID,
		ActionKind:        actionKind,
		TargetResource:    prompt.Target,
		Command:           prompt.Target,
		Transport:         peerTransportName(b.conn),
		ProtectedPath:     isApprovalTargetProtected(actionKind, prompt.Target, b.gw.cfg.UserHome),
		Destructive:       destructive,
	})
	if !ok {
		return "", false
	}
	if receipt.Decision == auth.GuardianAllowLowRisk && prompt.Kind != "exit_plan" {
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

	reply, _, err := b.gw.requestApproval(withPermissionHookDispatched(b.ctx), b.conn, &clefpb.ApprovalRequest{
		ApprovalId:     fmt.Sprintf("ap-%s-%s-%s", fallbackStr(b.toolID, "agent"), b.runID, sanitizeCodexBlockSuffix(prompt.RequestID, 0)),
		RunId:          b.runID,
		SessionId:      b.sessionID,
		ProjectId:      b.projectID,
		Kind:           clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:      codexApprovalRiskLevel(prompt, destructive),
		TargetResource: prompt.Target,
		ImpactScope:    fallbackStr(prompt.ImpactScope, "Agent action requires approval"),
	}, b.toolID, prompt.Kind)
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
	case clefpb.GrantScope_GRANT_SCOPE_ONCE, clefpb.GrantScope_GRANT_SCOPE_PROJECT:
		return "accept"
	default:
		return "decline"
	}
}

func (g *Gateway) turnContext(req *clefpb.SendPromptRequest) (ComputerUseEndpoint, string, map[string]any, map[string]string, coordRunConfig, []sandbox.PathGrant, error) {
	sid := req.GetSessionId()
	var ep ComputerUseEndpoint
	var servers map[string]any
	if req.GetWorkspaceMode() == "" {
		ep, servers = g.prepareComputerUseForRun()
	}
	prompt, mcps, env, grants := g.resolveMountedRunContext(req.GetMountedSkills(), req.GetMountedMcps(), servers)
	prompt = combinePromptSections(g.resolveSessionAgentProfilePrompt(sid), prompt)
	if req.GetWorkspaceMode() == "discuss" {
		return ep, prompt + "\nAnswer only from the conversation. Do not use tools or access files.", nil, nil, coordRunConfig{}, nil, nil
	}
	if req.GetWorkspaceMode() != "" {
		session := g.sessionSnapshot(sid)
		decisions, err := g.turnDecisions(req, session)
		if err != nil {
			return ep, "", nil, nil, coordRunConfig{}, nil, err
		}
		prompt = combinePromptSections(decisions, prompt)
		if req.GetWorkspaceMode() == "coordinate" {
			cfg, merged, tools, err := g.mergeCoordinatorForRun(sid, req.GetToolId(), prompt, nil)
			return ep, merged, tools, env, cfg, nil, err
		}
		if g.isProjectMainChatSession(session) {
			prompt = combinePromptSections("You are the read-only project coordinator. Discuss the current work. Do not start tasks or change the project.", prompt)
		}
		return ep, prompt, nil, env, coordRunConfig{}, nil, nil
	}
	cfg, prompt, mcps, err := g.mergeCoordinatorForRun(sid, req.GetToolId(), appendBuiltinA2UISkillPrompt(prompt), mcps)
	return ep, prompt, mcps, env, cfg, grants, err
}

func (g *Gateway) turnDecisions(req *clefpb.SendPromptRequest, session *clefpb.Session) (string, error) {
	if session.GetProjectId() == "" || req.GetHandoffConfirmed() || (g.cfg.Sessions != nil && g.cfg.Sessions.History(session.GetId()).Reviewed != "") {
		return "", nil
	}
	memory, err := g.projects.ReadProjectMemory(session.GetProjectId())
	if err != nil || memory.Content == "" {
		return "", err
	}
	return "[Project decisions, context only]\n" + g.scrubber.ScrubString(memory.Content), nil
}

func (g *Gateway) turnEnvironment(req *clefpb.SendPromptRequest, prep map[string]string, ep ComputerUseEndpoint, mounted map[string]string, coord coordRunConfig) map[string]string {
	env := buildToolEnvOverlay(prep, ep, g.RuntimeSecrets(), mounted)
	if req.GetWorkspaceMode() == "" {
		g.attachToolRelayEnv(req.GetSessionId(), env)
	}
	if coord.Token != "" {
		env["SOLIR_COORDINATOR_TOKEN"] = coord.Token
	}
	return env
}
