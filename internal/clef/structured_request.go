package clef

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func (g *Gateway) turnFiles(req *clefpb.SendPromptRequest) (*sandbox.SandboxLayout, stagedAttachments, error) {
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		return nil, stagedAttachments{}, err
	}
	attachments, err := g.resolveValidatedAttachments(req.GetSessionId(), req.GetAttachments(), layout)
	return layout, attachments, err
}

func (g *Gateway) appendSparseAddDirArg(sessionID, toolID string, readOnly bool, args []string) []string {
	if !strings.EqualFold(toolID, "claude") {
		return args
	}
	refSourceDir := g.sparseReferenceSourceDir(sessionID, readOnly)
	if refSourceDir == "" {
		return args
	}
	return append(args, "--add-dir", refSourceDir)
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
	envOverlay := g.turnEnvironment(ctx, sendReq, prep.EnvOverlay, ep, mountedEnv, coordCfg)
	binding := g.turnBinding(layout, profileID, prep.RunDir, sendReq)
	envUnset, err := models.ApplyBinding(binding, envOverlay, &extraArgs)
	if err != nil {
		return adapters.TurnRequest{}, err
	}

	workDir, readOnly, dirErr := g.turnDirectory(layout, sendReq)
	if dirErr != nil {
		return adapters.TurnRequest{}, dirErr
	}
	extraArgs = g.appendSparseAddDirArg(sessionID, toolID, readOnly, extraArgs)
	model, err := applyMagpieBinding(toolID, binding.RuntimeModel(sendReq.GetModel()), envOverlay, &extraArgs)
	if err != nil {
		return adapters.TurnRequest{}, err
	}
	if authMsg, ok := g.checkToolAuthReady(ctx, sessionID, profileID, toolID, binPath, workDir, envOverlay, layout); !ok {
		return adapters.TurnRequest{}, errors.New(authMsg)
	}

	execGrants := append(threadGrants(ephemeralGrantForTool(toolID, prep.RunDir, envOverlay), attachments.paths), mountedGrants...)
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
		SystemPrompt:       systemPrompt,
		GeneratedImageHome: fallbackStr(envOverlay["CODEX_HOME"], filepath.Join(layout.ProfileHome(profileID), ".codex")),
		WorkerIsolationKey: computeCodexWorkerIsolationKey(layout.ProfileHome(profileID), coordCfg, codexWorkerHomeScope(envOverlay), extraArgs, execGrants, g.pluginToolsRevision()),
		ExtraArgs:          extraArgs,
		Attachments:        attachments.paths,
		Images:             attachments.images,
		PathOnlyImage:      attachments.unsupportedImage || (attachments.localImage && g.adapters.Capabilities(toolID).LocalImageInput != adapters.Native),
		MCPServers:         prep.TypedMCPServers,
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
	return g.finishTurnRequest(ctx, sendReq, coordCfg, turn, prep, snap)
}

func (g *Gateway) turnBinding(layout *sandbox.SandboxLayout, profile, runDir string, req *clefpb.SendPromptRequest) isolation.MaaSBindingSpec {
	spec := g.buildMaasBindingSpec(layout.Root, req.GetToolId(), req.GetModel())
	if spec.CLI == "dsh" {
		spec.SandboxRoot, spec.RunDir = layout.ProfileHome(profile), runDir
	}
	return spec
}

func (g *Gateway) finishTurnRequest(ctx context.Context, sendReq *clefpb.SendPromptRequest, coordCfg coordRunConfig, turn adapters.TurnRequest, prep *isolation.PreparedRun, snap sandbox.PersistedPolicy) (adapters.TurnRequest, error) {
	memory, err := g.turnMemory(sendReq)
	if err != nil {
		return adapters.TurnRequest{}, err
	}
	turn.MemoryPreferences = memory
	permission := g.configureAgentTurn(ctx, sendReq, &turn)
	g.bindProjectWorkerScope(sendReq, coordCfg, &turn)
	projection.ScopeAntigravityWorker(&turn, prep.SettingsPath, prep.MCPPath, prep.RunDir, sendReq.GetWorkspaceMode(), snap)
	permission.ScopeWorker(&turn)
	g.ensureNativeScope(sendReq, &turn)
	if sendReq.GetWorkspaceMode() != proposeMode {
		g.configureContinuation(sendReq, &turn, snap)
	}
	turn.Prompt = g.promptForTurn(sendReq, &turn)
	return turn, nil
}

func (g *Gateway) missingToolMessage(toolID string) string {
	var listed []tools.ToolEntry
	if g.cfg.Tools != nil {
		listed = g.cfg.Tools.List().Tools
	}
	return projection.MissingToolMessage(toolID, listed)
}

func (g *Gateway) checkToolAuthReady(
	ctx context.Context,
	sessionID, profileID, toolID, binPath, workDir string,
	envOverlay map[string]string,
	layout *sandbox.SandboxLayout,
) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(toolID)) {
	case "codex":
		return projection.CheckCodexSandboxAuthReady(layout.ProfileHome(profileID), envOverlay)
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

func ephemeralGrantForTool(toolID, runDir string, envOverlay map[string]string) string {
	return projection.EphemeralGrantForTool(toolID, runDir, envOverlay)
}

func codexWorkerHomeScope(envOverlay map[string]string) string {
	return projection.WorkerHomeScope(envOverlay)
}

func computeCodexWorkerIsolationKey(
	profileID string,
	coordCfg coordRunConfig,
	codexHome string,
	extraArgs []string,
	grants []sandbox.PathGrant, rev uint64,
) string {
	grantParts := make([]string, 0, len(grants))
	for _, gr := range grants {
		grantParts = append(grantParts, fmt.Sprintf("%s|%s|%s", gr.Path, gr.Access, gr.Scope))
	}
	return projection.ComputeCodexIsolationKey(projection.IsolationSpec{
		ProfileID:       profileID,
		CodexHome:       codexHome,
		CoordSocketPath: coordCfg.SocketPath,
		CoordSessionID:  coordCfg.SessionID,
		CoordToken:      coordCfg.Token,
		IsMainChat:      coordCfg.IsMainChat,
		ExtraArgs:       extraArgs,
		GrantSpecs:      grantParts,
		PluginToolsRev:  rev,
	})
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
	if req.GetWorkspaceMode() == "" {
		if refSourceDir := g.sparseReferenceSourceDir(sid, false); refSourceDir != "" {
			prompt = combinePromptSections(prompt, g.scrubber.ScrubString(sparseWorkerPromptSection(refSourceDir)))
			grants = append(grants, sandbox.PathGrant{Path: refSourceDir, Access: sandbox.AccessReadOnly, Scope: sandbox.ScopeOnce})
		}
		cfg, prompt, mcps, err := g.mergeCoordinatorForRun(sid, req.GetToolId(), appendBuiltinA2UISkillPrompt(prompt), mcps)
		return ep, prompt, mcps, env, cfg, grants, err
	}
	session := g.sessionSnapshot(sid)
	decisions, err := g.turnDecisions(req, session)
	if err != nil {
		return ep, "", nil, nil, coordRunConfig{}, nil, err
	}
	prompt = combinePromptSections(decisions, prompt)
	if req.GetWorkspaceMode() == workspaceMode && g.manualWorkspace(session) {
		return ep, combinePromptSections("Work in the selected directory. Automatic task assignment is disabled.", prompt), nil, env, coordRunConfig{}, nil, nil
	}
	if dispatchMode(req.GetWorkspaceMode()) {
		cfg, merged, tools, err := g.mergeCoordinatorForRun(sid, req.GetToolId(), prompt, nil)
		return ep, merged, tools, env, cfg, nil, err
	}
	if g.isProjectMainChatSession(session) {
		prompt = combinePromptSections("You are the read-only project coordinator. Discuss the current work. Do not start tasks or change the project.", prompt)
	}
	var modeGrants []sandbox.PathGrant
	if req.GetWorkspaceMode() == "write" {
		if refSourceDir := g.sparseReferenceSourceDir(sid, false); refSourceDir != "" {
			prompt = combinePromptSections(prompt, g.scrubber.ScrubString(sparseWorkerPromptSection(refSourceDir)))
			modeGrants = append(modeGrants, sandbox.PathGrant{Path: refSourceDir, Access: sandbox.AccessReadOnly, Scope: sandbox.ScopeOnce})
		}
	}
	return ep, prompt, nil, env, coordRunConfig{}, modeGrants, nil

}

func (g *Gateway) reviewedChild(session *clefpb.Session) bool {
	parent := session.GetParentSessionId()
	return parent != "" && g.cfg.Sessions != nil && (!g.proposalKnowledgeEnabled(session.GetId()) || !g.proposalKnowledgeEnabled(parent))
}

func (g *Gateway) turnDecisions(req *clefpb.SendPromptRequest, session *clefpb.Session) (string, error) {
	project := session.GetProjectId()
	if project == "" || req.GetHandoffConfirmed() || g.reviewedChild(session) || (g.cfg.Sessions != nil && g.cfg.Sessions.History(session.GetId()).Reviewed != "") {
		return "", nil
	}
	memory, err := g.projects.ReadProjectMemory(project)
	if err != nil {
		return "", err
	}
	artifacts, err := g.projects.ProjectArtifactContext(project)
	if err != nil {
		return "", err
	}
	memory.Content = g.scrubber.ScrubString(memory.Content)
	return projection.ProjectContext(memory.DecisionContext(), g.scrubber.ScrubString(artifacts)), nil
}

func (g *Gateway) turnEnvironment(ctx context.Context, req *clefpb.SendPromptRequest, prep map[string]string, ep ComputerUseEndpoint, mounted map[string]string, coord coordRunConfig) map[string]string {
	if a, ok := ctx.Value(agentRunKey{}).(agentRun); ok && a.repair != nil {
		return buildToolEnvOverlay(prep, ComputerUseEndpoint{}, nil, nil)
	}
	env := buildToolEnvOverlay(prep, ep, g.RuntimeSecrets(), mounted)
	if req.GetWorkspaceMode() == "" {
		g.attachToolRelayEnv(req.GetSessionId(), env)
	}
	if coord.Token != "" {
		env["SOLIR_COORDINATOR_TOKEN"] = coord.Token
	}
	return env
}
