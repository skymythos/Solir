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

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func scopeClaudeTools(ctx context.Context, req *clefpb.SendPromptRequest, args []string) []string {
	if req.GetToolId() != "claude" {
		return args
	}
	switch req.GetWorkspaceMode() {
	case proposeMode:
		return append(args, "--tools", "Read,Glob,Grep")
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

	execGrants := append(threadGrants(ephemeralGrantForTool(toolID, prep.RunDir, envOverlay), attachments.paths), mountedGrants...)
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
		WorkerIsolationKey: computeCodexWorkerIsolationKey(layout.ProfileHome(profileID), coordCfg, codexWorkerHomeScope(envOverlay), extraArgs, execGrants, g.pluginToolsRevision()),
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
	if sendReq.GetWorkspaceMode() != proposeMode {
		g.configureContinuation(sendReq, &turn, snap)
	}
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

func ephemeralGrantForTool(toolID, runDir string, envOverlay map[string]string) string {
	if !strings.EqualFold(strings.TrimSpace(toolID), "codex") {
		return runDir
	}
	delete(envOverlay, "SOLIR_EPHEMERAL_RUN_DIR")
	delete(envOverlay, "SOLIR_CODEX_MCP_CONFIG")
	return ""
}

func codexWorkerHomeScope(envOverlay map[string]string) string {
	home := envOverlay["CODEX_HOME"]
	digest := codexWorkerEnvDigest(envOverlay)
	if digest == "" {
		return home
	}
	return home + "|" + digest
}

func codexWorkerEnvDigest(env map[string]string) string {
	if len(env) == 0 {
		return ""
	}
	keys := make([]string, 0, len(env))
	for k := range env {
		if k == "SOLIR_MAAS_API_KEY" || strings.HasPrefix(k, "SOLIR_TOOL_RELAY_") {
			keys = append(keys, k)
		}
	}
	if len(keys) == 0 {
		return ""
	}
	slices.Sort(keys)
	h := sha256.New()
	for _, k := range keys {
		writeHashParts(h, k, env[k])
	}
	return hex.EncodeToString(h.Sum(nil))[:24]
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
	if coordCfg.Token != "" {
		tokSum := sha256.Sum256([]byte(coordCfg.Token))
		writeHashParts(h, "coordTok", hex.EncodeToString(tokSum[:12]))
	}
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

func (g *Gateway) turnContext(req *clefpb.SendPromptRequest) (ComputerUseEndpoint, string, map[string]any, map[string]string, coordRunConfig, []sandbox.PathGrant, error) {
	sid := req.GetSessionId()
	if req.GetWorkspaceMode() == proposeMode {
		skills, _, _, _ := g.resolveMountedRunContext(req.GetMountedSkills(), nil, nil)
		prompt := combinePromptSections(g.resolveSessionAgentProfilePrompt(sid), skills)
		cfg, merged, tools, err := g.mergeCoordinatorForRun(sid, req.GetToolId(), prompt, nil)
		return ComputerUseEndpoint{}, merged, tools, nil, cfg, nil, err
	}
	ep, servers := g.prepareComputerUseForRun(req)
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

func (g *Gateway) reviewedChild(session *clefpb.Session) bool {
	parent := session.GetParentSessionId()
	return parent != "" && g.cfg.Sessions != nil && (!g.proposalKnowledgeEnabled(session.GetId()) || !g.proposalKnowledgeEnabled(parent))
}

func (g *Gateway) turnDecisions(req *clefpb.SendPromptRequest, session *clefpb.Session) (string, error) {
	if session.GetProjectId() == "" || req.GetHandoffConfirmed() || g.reviewedChild(session) || (g.cfg.Sessions != nil && g.cfg.Sessions.History(session.GetId()).Reviewed != "") {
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
