package clef

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
)

type coordRunConfig struct {
	SocketPath    string
	BinaryPath    string
	Token         string
	ProjectID     string
	SessionID     string
	IsMainChat    bool
	Proposing     bool
	IsGeneralChat bool
	SystemPrompt  string
	PluginTools   []mcp.ToolDef
}

func (g *Gateway) isProjectMainChatSession(sess *clefpb.Session) bool {
	return sess.GetId() != "" && sess.GetId() == g.projectMainSessionID(sess.GetProjectId())
}

func (g *Gateway) resolveCoordinatorBinary() (string, error) {
	if strings.TrimSpace(g.coordBinaryOverride) != "" {
		return strings.TrimSpace(g.coordBinaryOverride), nil
	}
	exe, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("resolve executable: %w", err)
	}
	info, statErr := os.Stat(exe)
	if statErr != nil || info.IsDir() {
		return "", fmt.Errorf("invalid executable %q", exe)
	}
	return filepath.Clean(exe), nil
}

func (g *Gateway) prepareCoordinatorForRun(sessionID string) (coordRunConfig, map[string]any, error) {
	sess := g.sessionSnapshot(sessionID)
	if sess == nil || g.reviewedChild(sess) {
		return coordRunConfig{}, nil, nil
	}
	isGeneral := isGeneralChatSession(sess)
	projectScopeID := strings.TrimSpace(sess.GetProjectId())
	if projectScopeID == "" && !isGeneral {
		return coordRunConfig{}, nil, nil
	}
	if projectScopeID == "" {
		projectScopeID = workspaceScopeProjectID
	}
	binPath, err := g.resolveCoordinatorBinary()
	if err != nil {
		return coordRunConfig{}, nil, err
	}
	sockPath, tok, err := g.mintCoordinatorSessionToken(projectScopeID, sess.GetId())
	if err != nil {
		return coordRunConfig{}, nil, err
	}
	isMain := !isGeneral && g.isProjectMainChatSession(sess)
	var sysPrompt string
	proposing := g.proposing(sessionID)
	action := dispatchThreadTool
	switch {
	case proposing:
		sysPrompt = g.proposalSystemPrompt(sess)
		action = proposalTool
	case g.dispatchRun(sessionID) != "":
		sysPrompt = "You are the read-only project coordinator. Plan the requested work and call the solir-coordinator MCP project_dispatch_thread tool once for each independent assignment in this turn. Respect requested cli IDs (claude for Claude Code, codex for Codex). Omit model to use configured bindings. Use brief titles in the user language. Assign disjoint paths. Preserve the exact user constraints. When Solir runs tests, leave those tests to Solir. Claude edit workers have Read, Glob, Grep, Edit and Write only. Solir handles checks. For Codex allow read-only commands needed to inspect the assigned files unless explicitly forbidden. Respect explicit bans on shell access. New worktrees start from HEAD and exclude uncommitted edits. Include only the necessary task instructions. State the desired end state positively, e.g. leave edits uncommitted for review. Do not append lists of prohibited commands, as naming them can trigger an approval. Use use_worktree=true for edits, false for research. Never edit, use a shell to dispatch, or use built-in subagents. After all calls, report each actual [title](solir://thread/<thread_id>) and runtime, then stop without polling. Solir will return the results for review. Report any dispatch error honestly."
	default:
		sysPrompt = resolveCoordinatorSystemPrompt(g.projects, sess.GetProjectId(), isMain, isGeneral)
	}
	if isMain {
		sysPrompt = g.appendCoordinatorRoster(sysPrompt, sess, action)
	}
	cfg := coordRunConfig{
		SocketPath:    sockPath,
		BinaryPath:    binPath,
		Token:         tok,
		ProjectID:     projectScopeID,
		SessionID:     sess.GetId(),
		IsMainChat:    isMain,
		Proposing:     proposing,
		IsGeneralChat: isGeneral,
		SystemPrompt:  sysPrompt,
		PluginTools:   g.activePluginToolDefs(),
	}
	mcpEntry := map[string]any{
		"solir-coordinator": map[string]any{
			"command": binPath,
			"args": []string{
				"coordinator-mcp",
				"--socket", sockPath,
				"--project-id", projectScopeID,
				"--session-id", sess.GetId(),
			},
		},
	}
	return cfg, mcpEntry, nil
}

func (g *Gateway) appendCoordinatorRoster(prompt string, sess *clefpb.Session, action string) string {
	prompt = combinePromptSections(prompt, g.scrubber.ScrubString(projection.AvailableThreadRuntimes(g.runtimeCLIs(), action)))
	parent := ""
	if action == proposalTool {
		if !g.proposalKnowledgeEnabled(sess.Id) {
			return prompt
		}
		parent = sess.Id
	}
	roster := projection.ExistingProjectThreads(g.coordinatorThreads(sess.ProjectId, parent), action, g.sessionStatus)
	return combinePromptSections(prompt, g.scrubber.ScrubString(roster))
}

func (g *Gateway) proposalKnowledgeEnabled(session string) bool {
	return g.cfg.Sessions != nil && g.cfg.Sessions.History(session).Reviewed == ""
}

func (g *Gateway) proposalSystemPrompt(sess *clefpb.Session) string {
	if !g.proposalKnowledgeEnabled(sess.Id) {
		return projectProposalPrompt
	}
	knowledge := g.projects.BuildProjectKnowledgePromptSection(sess.ProjectId)
	if knowledge == "" {
		return projectProposalPrompt
	}
	return combinePromptSections(projectProposalPrompt, "[Project context only]\n"+g.scrubber.ScrubString(knowledge))
}

func resolveCoordinatorSystemPrompt(projMgr interface{ BuildProjectKnowledgePromptSection(string) string }, projectID string, isMain, isGeneral bool) string {
	if isGeneral {
		return generalChatSystemPrompt
	}
	sysPrompt := threadKnowledgeSystemPrompt
	if isMain {
		sysPrompt = coordinatorSystemPrompt
	}
	if projMgr != nil && strings.TrimSpace(projectID) != "" {
		if knowledge := projMgr.BuildProjectKnowledgePromptSection(projectID); knowledge != "" {
			sysPrompt = sysPrompt + "\n\n" + knowledge
		}
	}
	return sysPrompt
}

func (g *Gateway) coordinatorThreads(project, parent string) []*clefpb.Session {
	g.stateMu.RLock()
	var children []*clefpb.Session
	for _, s := range g.sessionsMeta {
		if s.GetProjectId() == project && !s.GetArchived() && s.GetId() != g.projectsMeta[project].GetMainSessionId() {
			children = append(children, proto.CloneOf(s))
		}
	}
	g.stateMu.RUnlock()
	if parent == "" {
		return children
	}
	return slices.DeleteFunc(children, func(s *clefpb.Session) bool {
		return !g.visibleProposalChild(s, parent)
	})
}

func (g *Gateway) activePluginToolDefs() []mcp.ToolDef {
	if g.pluginMgr == nil {
		return nil
	}
	specs := g.pluginMgr.ActiveTools()
	if len(specs) == 0 {
		return nil
	}
	out := make([]mcp.ToolDef, 0, len(specs))
	for _, spec := range specs {
		out = append(out, spec.Def)
	}
	return out
}

func (g *Gateway) pluginToolsRevision() uint64 {
	if g.pluginMgr == nil {
		return 0
	}
	return g.pluginMgr.ToolsRevision()
}

func buildCoordinatorPromptForCLI(toolID string, cfg coordRunConfig) string {
	cli := strings.ToLower(strings.TrimSpace(toolID))
	if cfg.Proposing || cli == "agy" || cli == "claude" || cli == "codex" || cfg.BinaryPath == "" || cfg.SocketPath == "" {
		return cfg.SystemPrompt
	}
	bridge := projection.CoordinatorBridge{
		BinaryPath: cfg.BinaryPath, SocketPath: cfg.SocketPath, ProjectID: cfg.ProjectID, SessionID: cfg.SessionID,
		IsMainChat: cfg.IsMainChat, IsGeneralChat: cfg.IsGeneralChat, SystemPrompt: cfg.SystemPrompt,
	}
	for _, tool := range cfg.PluginTools {
		bridge.PluginTools = append(bridge.PluginTools, projection.BridgePlugin{Name: tool.Name, Description: tool.Description, Parameters: tool.Parameters})
	}
	return bridge.Prompt()
}
