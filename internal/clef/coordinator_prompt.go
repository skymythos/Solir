package clef

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
)

const existingThreadLimit = 12

type coordRunConfig struct {
	SocketPath    string
	BinaryPath    string
	Token         string
	ProjectID     string
	SessionID     string
	IsMainChat    bool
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
	if sess == nil {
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
	sysPrompt := resolveCoordinatorSystemPrompt(g.projects, sess.GetProjectId(), isMain, isGeneral)
	if g.dispatchRun(sessionID) != "" {
		sysPrompt = "You are the read-only project coordinator. Plan the requested work and call the solir-coordinator MCP project_dispatch_thread tool once for each independent assignment in this turn. Respect requested cli IDs (claude for Claude Code, codex for Codex). Omit model to use configured bindings. Use brief titles in the user language. Assign disjoint paths. Preserve the exact user constraints. When Solir runs tests, leave those tests to Solir. Claude edit workers have Read, Glob, Grep, Edit and Write only. Solir handles checks. For Codex allow read-only commands needed to inspect the assigned files unless explicitly forbidden. Respect explicit bans on shell access. New worktrees start from HEAD and exclude uncommitted edits. Include only the necessary task instructions. State the desired end state positively, e.g. leave edits uncommitted for review. Do not append lists of prohibited commands, as naming them can trigger an approval. Use use_worktree=true for edits, false for research. Never edit, use a shell to dispatch, or use built-in subagents. After all calls, report each actual [title](solir://thread/<thread_id>) and runtime, then stop without polling. Solir will return the results for review. Report any dispatch error honestly."
	}
	if isMain {
		if runtimesSection := g.buildAvailableThreadRuntimesPromptSection(); runtimesSection != "" {
			sysPrompt = sysPrompt + "\n\n" + runtimesSection
		}
		if threadsSection := g.buildExistingProjectThreadsPromptSection(sess.GetProjectId()); threadsSection != "" {
			sysPrompt = sysPrompt + "\n\n" + threadsSection
		}
	}
	cfg := coordRunConfig{
		SocketPath:    sockPath,
		BinaryPath:    binPath,
		Token:         tok,
		ProjectID:     projectScopeID,
		SessionID:     sess.GetId(),
		IsMainChat:    isMain,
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

func formatRuntimeCatalogLine(c *clefpb.CliRuntimeInfo) string {
	var parts []string
	if c.GetMode() == "maas" && c.GetProviderName() != "" {
		parts = append(parts, "maas:"+c.GetProviderName())
	}
	if def := strings.TrimSpace(c.GetDefaultModel()); def != "" {
		parts = append(parts, "default: "+def)
	}
	if models := c.GetModels(); len(models) > 0 {
		parts = append(parts, "models: ["+strings.Join(models, ", ")+"]")
	}
	if efforts := c.GetEffortLevels(); len(efforts) > 0 {
		parts = append(parts, "efforts: ["+strings.Join(efforts, ", ")+"]")
	}
	if len(parts) == 0 {
		return "- " + c.GetId()
	}
	return fmt.Sprintf("- %s (%s)", c.GetId(), strings.Join(parts, "; "))
}

func (g *Gateway) buildAvailableThreadRuntimesPromptSection() string {
	clis := g.runtimeCLIs()
	var lines []string
	for _, c := range clis {
		if !c.GetFound() || !c.GetEnabled() {
			continue
		}
		lines = append(lines, formatRuntimeCatalogLine(c))
	}
	if len(lines) == 0 {
		return ""
	}
	return "Available Thread Worker Runtimes (for project_dispatch_thread cli / model / effort):\n" + strings.Join(lines, "\n")
}

func formatExistingThreadLine(sess *clefpb.Session, status string) string {
	mode := "read_only"
	if sess.GetWorktreeMode() == "worktree" {
		mode = "worktree"
	}
	parts := []string{
		"thread_id=" + sess.GetId(),
		"status=" + status,
		"mode=" + mode,
		"cli=" + fallbackStr(sess.GetToolId(), "auto"),
	}
	if branch := strings.TrimSpace(sess.GetBranch()); branch != "" {
		parts = append(parts, "branch="+branch)
	}
	return fmt.Sprintf("- [%s](solir://thread/%s) (%s)", fallbackStr(sess.GetTitle(), sess.GetId()), sess.GetId(), strings.Join(parts, ", "))
}

func (g *Gateway) buildExistingProjectThreadsPromptSection(projectID string) string {
	pid := strings.TrimSpace(projectID)
	if pid == "" {
		return ""
	}
	g.stateMu.RLock()
	children := make([]*clefpb.Session, 0)
	for _, s := range g.sessionsMeta {
		if s == nil || s.GetProjectId() != pid || s.GetArchived() || s.GetId() == g.projectsMeta[pid].GetMainSessionId() {
			continue
		}
		children = append(children, s)
	}
	g.stateMu.RUnlock()
	if len(children) == 0 {
		return ""
	}
	slices.SortFunc(children, func(a, b *clefpb.Session) int {
		if cmp := strings.Compare(b.GetUpdatedAt(), a.GetUpdatedAt()); cmp != 0 {
			return cmp
		}
		return strings.Compare(b.GetId(), a.GetId())
	})
	if len(children) > existingThreadLimit {
		children = children[:existingThreadLimit]
	}
	lines := make([]string, 0, len(children))
	for _, ch := range children {
		lines = append(lines, formatExistingThreadLine(ch, g.sessionStatus(ch.GetId())))
	}
	return "Existing Project Threads (pass thread_id to project_dispatch_thread to continue a compatible thread for related follow-up work instead of creating a duplicate):\n" + strings.Join(lines, "\n")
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

func coordinatorToolsPromptList(isMainChat, isGeneralChat bool, pluginTools []mcp.ToolDef) string {
	var b strings.Builder
	if isMainChat {
		b.WriteString("- project_dispatch_thread: {\"thread_id\":\"...\",\"title\":\"...\",\"prompt\":\"...\",\"cli\":\"...\",\"model\":\"...\",\"effort\":\"...\",\"use_worktree\":false,\"wait\":false,\"wake_policy\":\"all_done\"}\n")
		b.WriteString("- project_list_threads: {}\n")
		b.WriteString("- project_inspect_thread: {\"thread_id\":\"...\"}\n")
		b.WriteString("- project_stop_thread: {\"thread_id\":\"...\"}\n")
		b.WriteString("- project_pty_list: {}\n")
		b.WriteString("- project_pty_write_stdin: {\"pty_session_id\":\"...\",\"input\":\"...\"}\n")
		b.WriteString("- tool_relay_request_grant: {\"target_url\":\"https://...\",\"secret_key_ref\":\"...\",\"header_name\":\"Authorization\",\"ttl_seconds\":600}\n")
	}
	if isMainChat || isGeneralChat {
		b.WriteString("- solir_list_employees: {}\n")
		b.WriteString("- solir_create_employee: {\"name\":\"...\",\"role\":\"...\",\"description\":\"...\",\"default_tool_id\":\"claude\",\"system_prompt\":\"...\"}\n")
		b.WriteString("- solir_delete_employee: {\"profile_id\":\"...\"}\n")
		b.WriteString("- solir_list_automations: {}\n")
		b.WriteString("- solir_create_automation: {\"name\":\"...\",\"prompt\":\"...\",\"project_id\":\"...\",\"tool_id\":\"claude\",\"schedule\":\"manual\",\"enabled\":true}\n")
		b.WriteString("- solir_run_automation: {\"automation_id\":\"...\"}\n")
	}
	if !isGeneralChat {
		b.WriteString("- project_memory_read: {}\n")
		b.WriteString("- project_memory_write: {\"content\":\"...\",\"mode\":\"append\"}\n")
		b.WriteString("- project_artifact_list: {}\n")
		b.WriteString("- project_artifact_read: {\"path\":\"...\"}\n")
		b.WriteString("- project_artifact_write: {\"path\":\"...\",\"title\":\"...\",\"content\":\"...\"}\n")
	}
	b.WriteString("- ui_render_surface: {\"ndjson\":\"...\"}")
	for _, pt := range pluginTools {
		schemaRaw, err := json.Marshal(pt.Parameters)
		if err != nil || len(schemaRaw) == 0 {
			schemaRaw = []byte("{}")
		}
		fmt.Fprintf(&b, "\n- %s: %s (schema: %s)", pt.Name, pt.Description, string(schemaRaw))
	}
	return b.String()
}

func buildCoordinatorPromptForCLI(toolID string, cfg coordRunConfig) string {
	cli := strings.ToLower(strings.TrimSpace(toolID))
	if cli == "agy" || cli == "claude" || cli == "codex" || cfg.BinaryPath == "" || cfg.SocketPath == "" {
		return cfg.SystemPrompt
	}
	dispatchRule := "Solir project knowledge tools ARE enabled in this session via your shell command bridge (SOLIR_COORDINATOR_TOKEN is already set in env); do NOT claim coordinator tools are missing."
	if cfg.IsGeneralChat {
		dispatchRule = fmt.Sprintf(
			"Solir Workspace Employee & Automation tools ARE enabled in this session via your shell command bridge (SOLIR_COORDINATOR_TOKEN is already set in env); NEVER claim coordinator tools are missing.\n"+
				"When the user asks to create or list employees or automations, run this shell command with --tool solir_create_employee or solir_create_automation:\n"+
				"%q coordinator-call --socket %q --project-id %q --session-id %q --tool solir_create_employee --input '{\"name\":\"...\",\"role\":\"...\"}'",
			cfg.BinaryPath,
			cfg.SocketPath,
			cfg.ProjectID,
			cfg.SessionID,
		)
	} else if cfg.IsMainChat {
		dispatchRule = fmt.Sprintf(
			"Solir Project Coordinator tools ARE enabled in this session via your shell command bridge (SOLIR_COORDINATOR_TOKEN is already set in env); NEVER claim coordinator tools are missing.\n"+
				"Proactively run this shell command with --tool project_dispatch_thread whenever a task requires multi-file/whole-repo analysis, architecture or code review, deep debugging (use_worktree=false), or ANY code modification, refactoring, testing, or build (use_worktree=true). Include \"thread_id\":\"<existing_id>\" when routing a related follow-up back into an existing compatible thread instead of creating a duplicate. Do NOT wait for the user to mention \"thread\", NEVER attempt direct repository edits (repository access is strictly read-only in main chat), and NEVER fall back to internal subagents (invoke_subagent); customize optional \"cli\", \"model\", and \"effort\" for the task (no need to match the main chat's CLI/model), and keep wait=false (never sleep or poll; Solir wakes you automatically when the thread finishes):\n"+
				"%q coordinator-call --socket %q --project-id %q --session-id %q --tool project_dispatch_thread --input '{\"title\":\"...\",\"prompt\":\"...\",\"cli\":\"...\",\"model\":\"...\",\"use_worktree\":false,\"wait\":false}'",
			cfg.BinaryPath,
			cfg.SocketPath,
			cfg.ProjectID,
			cfg.SessionID,
		)
	}
	return fmt.Sprintf(
		"%s\n\nSolir Project Coordinator Bridge:\n%s\nGeneral CLI bridge invocation:\n"+
			"%q coordinator-call --socket %q --project-id %q --session-id %q --tool <tool_name> --input '<json>'\n"+
			"Available <tool_name> values:\n%s",
		cfg.SystemPrompt,
		dispatchRule,
		cfg.BinaryPath,
		cfg.SocketPath,
		cfg.ProjectID,
		cfg.SessionID,
		coordinatorToolsPromptList(cfg.IsMainChat, cfg.IsGeneralChat, cfg.PluginTools),
	)
}
