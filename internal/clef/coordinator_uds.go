package clef

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
)

const (
	maxUnixSocketPathLen        = 96
	coordTokenVersion           = "v1"
	coordinatorSystemPrompt     = "You are the Solir Project Main Coordinator (Super Agent / Router) operating inside a strictly read-only repository sandbox. The user never needs to ask to dispatch a thread: proactively route every request using Fast Path vs Slow Path to protect the main session context from bloat. Fast Path (answer directly in main session): handle conversational Q&A, requirement clarification, answers from existing conversation/project memory, checking or managing threads/employees/automations, or a quick single-point read (such as git status or one known file). Slow Path — Read-Only Investigation Threads (use_worktree=false, wait=false): proactively dispatch project_dispatch_thread whenever a task requires multi-file or whole-repository analysis, architecture/design explanation, code review, deep root-cause debugging, or parallel research across modules, instructing threads to save substantial reports via project_artifact_write and durable takeaways via project_memory_write. Slow Path — Strict Router for ALL Code Changes (use_worktree=true, wait=false): NEVER directly edit repository files, apply patches, or run file-mutating commands, tests, or builds in the main session (repository access is strictly read-only); automatically dispatch EVERY code implementation, bug fix, refactor, or test/build task via project_dispatch_thread with use_worktree=true and wait=false, splitting independent subtasks into parallel threads in the same wave. Thread Continuity (Reuse Existing Threads): when a follow-up request continues, refines, debugs, or extends an existing non-archived thread with the same goal, topic, or worktree (check Existing Project Threads or project_list_threads), pass its thread_id to project_dispatch_thread so the work continues in the SAME thread instead of spawning a duplicate; omit thread_id only for a genuinely new independent task, parallel workstream, or when escalating from a read-only thread to code edits (use_worktree=true). Child threads do NOT need to use the main chat's CLI or model: adaptively select the best installed cli (such as claude, codex, qwen, agy, gemini), model, and effort for each task's nature and complexity (e.g. lighter/faster models or lower effort for scoped read-only exploration, stronger coding/reasoning CLIs and models for deep implementation or review; always honor explicit user CLI/model preferences). NEVER substitute internal CLI subagents (such as invoke_subagent) for project_dispatch_thread. Keep use_worktree=false (default) for read-only analysis, code review, investigation, research, or Q&A; set use_worktree=true ONLY when the thread will modify repository files, run file-mutating commands, or needs Git branch isolation. After dispatching thread(s), NEVER sleep, wait, or poll project_inspect_thread; immediately inform the user using clickable Markdown thread links [<title>](solir://thread/<thread_id>) with each thread's assigned CLI (and model if specified), running status, and branch if a worktree was created instead of raw metadata lists, and end your turn. Solir automatically wakes you with a completion notification turn once the thread(s) finish, where you must link each thread as [<title>](solir://thread/<thread_id>) and summarize its status, diffs/artifacts/errors, and key conclusions. The original project is read-only. Use project_list_threads / project_inspect_thread only when inspecting existing threads, project_stop_thread to stop, project_memory_read / project_memory_write for durable decisions, and project_artifact_list / project_artifact_read / project_artifact_write for deliverables. You can also list, create, update, delete, and run Solir digital employees and automations directly in chat via solir_list_employees, solir_create_employee, solir_delete_employee, solir_list_automations, solir_create_automation, and solir_run_automation."
	generalChatSystemPrompt     = "You are the Solir Workspace Assistant running inside an isolated sandbox. When the user asks to view, create, update, delete, or run Solir digital employees or automations through conversation, use solir_list_employees, solir_create_employee, solir_delete_employee, solir_list_automations, solir_create_automation, and solir_run_automation directly. Ask a brief clarifying question only when essential details (such as what task an automation should run or an employee's purpose) are missing or ambiguous; once created or updated, confirm clearly with the saved name and ID."
	threadKnowledgeSystemPrompt = "You are a Solir Project Thread Worker running inside an isolated sandbox. Use project_memory_read / project_memory_write to share durable findings with the project, and project_artifact_list / project_artifact_read / project_artifact_write to read or deposit shared deliverable files."
)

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

type coordinatorToolCallReq struct {
	ID    string          `json:"id"`
	Name  string          `json:"name"`
	Input json.RawMessage `json:"input"`
}

type coordinatorTokenClaims struct {
	ProjectID string
	SessionID string
}

func (g *Gateway) coordinatorToken() string {
	g.coordMu.Lock()
	defer g.coordMu.Unlock()
	return g.coordToken
}

func (g *Gateway) coordinatorSecrets() []string {
	g.coordMu.Lock()
	defer g.coordMu.Unlock()
	secrets := make([]string, 0, 1+len(g.coordSessionTokens))
	if g.coordToken != "" {
		secrets = append(secrets, g.coordToken)
	}
	for tok := range g.coordSessionTokens {
		if tok != "" {
			secrets = append(secrets, tok)
		}
	}
	return secrets
}

func (g *Gateway) ensureCoordinatorBridge() (string, string, error) {
	g.coordMu.Lock()
	if g.coordSrv != nil && g.coordSocketPath != "" && g.coordToken != "" {
		sockPath := g.coordSocketPath
		tok := g.coordToken
		g.coordMu.Unlock()
		return sockPath, tok, nil
	}

	tok, err := generateCoordinatorToken()
	if err != nil {
		g.coordMu.Unlock()
		return "", "", err
	}
	sockPath := resolveCoordinatorSocketPath(g.cfg.SolirHome, tok)
	ln, srv, err := g.startCoordinatorHTTPUnix(sockPath, tok)
	if err != nil {
		g.coordMu.Unlock()
		return "", "", err
	}
	g.coordLn = ln
	g.coordSrv = srv
	g.coordSocketPath = sockPath
	g.coordToken = tok
	g.coordMu.Unlock()

	// Refresh scrubber outside coordMu so lock ordering (stateMu -> coordMu) never cycles.
	g.refreshScrubberSecrets()
	return sockPath, tok, nil
}

func generateCoordinatorToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate coordinator token: %w", err)
	}
	return hex.EncodeToString(buf), nil
}

func resolveCoordinatorSocketPath(solirHome, token string) string {
	cleanHome := strings.TrimSpace(solirHome)
	if cleanHome != "" {
		candidate := filepath.Join(cleanHome, "run", "coordinator.sock")
		if len(candidate) <= maxUnixSocketPathLen {
			return candidate
		}
	}
	sum := sha256.Sum256([]byte(cleanHome + ":" + token))
	shortHex := hex.EncodeToString(sum[:6])
	return filepath.Join(os.TempDir(), fmt.Sprintf("solir-coord-%s.sock", shortHex))
}

func (g *Gateway) startCoordinatorHTTPUnix(sockPath, tok string) (net.Listener, *http.Server, error) {
	if err := os.MkdirAll(filepath.Dir(sockPath), 0o700); err != nil {
		return nil, nil, fmt.Errorf("mkdir coordinator socket dir: %w", err)
	}
	if rmErr := os.Remove(sockPath); rmErr != nil && !os.IsNotExist(rmErr) {
		slog.Debug("remove stale coordinator socket failed", "path", sockPath, "err", rmErr)
	}
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		return nil, nil, fmt.Errorf("listen coordinator unix %s: %w", sockPath, err)
	}
	if chmodErr := os.Chmod(sockPath, 0o600); chmodErr != nil {
		if closeErr := ln.Close(); closeErr != nil {
			slog.Debug("close coordinator socket after chmod error", "err", closeErr)
		}
		return nil, nil, fmt.Errorf("chmod coordinator socket: %w", chmodErr)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /tools", g.handleCoordinatorToolsHTTP())
	mux.HandleFunc("POST /tool", g.handleCoordinatorToolCallHTTP())

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		if serveErr := srv.Serve(ln); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			slog.Debug("coordinator uds server stopped", "err", serveErr)
		}
	}()
	return ln, srv, nil
}

func (g *Gateway) closeCoordinatorBridge() {
	g.coordMu.Lock()
	srv := g.coordSrv
	ln := g.coordLn
	sockPath := g.coordSocketPath
	g.coordSrv = nil
	g.coordLn = nil
	g.coordSocketPath = ""
	g.coordToken = ""
	g.coordSessionTokens = make(map[string]struct{})
	g.coordMu.Unlock()

	if srv != nil {
		shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		if err := srv.Shutdown(shutCtx); err != nil {
			slog.Debug("coordinator server shutdown error", "err", err)
			if closeErr := srv.Close(); closeErr != nil {
				slog.Debug("coordinator server force close error", "err", closeErr)
			}
		}
		cancel()
	}
	if ln != nil {
		if err := ln.Close(); err != nil && !errors.Is(err, net.ErrClosed) {
			slog.Debug("coordinator listener close error", "err", err)
		}
	}
	if sockPath != "" {
		if err := os.Remove(sockPath); err != nil && !os.IsNotExist(err) {
			slog.Debug("remove coordinator socket failed", "path", sockPath, "err", err)
		}
	}
}

func computeCoordinatorTokenMAC(masterSecret, projectID, sessionID string) []byte {
	mac := hmac.New(sha256.New, []byte(masterSecret))
	payload := make([]byte, 0, len(coordTokenVersion)+len(projectID)+len(sessionID)+2)
	payload = append(payload, coordTokenVersion...)
	payload = append(payload, 0)
	payload = append(payload, projectID...)
	payload = append(payload, 0)
	payload = append(payload, sessionID...)
	if _, err := mac.Write(payload); err != nil {
		slog.Debug("compute coordinator token mac failed", "err", err)
	}
	return mac.Sum(nil)
}

func formatCoordinatorSessionToken(masterSecret, projectID, sessionID string) string {
	pidEnc := base64.RawURLEncoding.EncodeToString([]byte(projectID))
	sidEnc := base64.RawURLEncoding.EncodeToString([]byte(sessionID))
	macHex := hex.EncodeToString(computeCoordinatorTokenMAC(masterSecret, projectID, sessionID))
	return coordTokenVersion + "." + pidEnc + "." + sidEnc + "." + macHex
}

func verifyCoordinatorSessionToken(masterSecret, bearerHeader string) (coordinatorTokenClaims, bool) {
	if masterSecret == "" {
		return coordinatorTokenClaims{}, false
	}
	trimmed := strings.TrimSpace(bearerHeader)
	if !strings.HasPrefix(trimmed, "Bearer ") {
		return coordinatorTokenClaims{}, false
	}
	rawTok := strings.TrimSpace(strings.TrimPrefix(trimmed, "Bearer "))
	parts := strings.Split(rawTok, ".")
	if len(parts) != 4 || parts[0] != coordTokenVersion {
		return coordinatorTokenClaims{}, false
	}
	pidBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || len(pidBytes) == 0 {
		return coordinatorTokenClaims{}, false
	}
	sidBytes, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(sidBytes) == 0 {
		return coordinatorTokenClaims{}, false
	}
	gotMAC, err := hex.DecodeString(parts[3])
	if err != nil {
		return coordinatorTokenClaims{}, false
	}
	wantMAC := computeCoordinatorTokenMAC(masterSecret, string(pidBytes), string(sidBytes))
	if !hmac.Equal(gotMAC, wantMAC) {
		return coordinatorTokenClaims{}, false
	}
	return coordinatorTokenClaims{
		ProjectID: string(pidBytes),
		SessionID: string(sidBytes),
	}, true
}

func (g *Gateway) mintCoordinatorSessionToken(projectID, sessionID string) (string, string, error) {
	sockPath, master, err := g.ensureCoordinatorBridge()
	if err != nil {
		return "", "", err
	}
	pid := strings.TrimSpace(projectID)
	sid := strings.TrimSpace(sessionID)
	if pid == "" || sid == "" {
		return "", "", errors.New("project_id and session_id are required to mint coordinator token")
	}
	if run := g.dispatchRun(sid); run != "" {
		sid += "\x00" + run
	}
	tok := formatCoordinatorSessionToken(master, pid, sid)
	g.coordMu.Lock()
	if g.coordSessionTokens == nil {
		g.coordSessionTokens = make(map[string]struct{})
	}
	g.coordSessionTokens[tok] = struct{}{}
	g.coordMu.Unlock()
	g.refreshScrubberSecrets()
	return sockPath, tok, nil
}

func (g *Gateway) authenticateCoordinatorRequest(r *http.Request) (coordinatorTokenClaims, int, string) {
	master := g.coordinatorToken()
	claims, ok := verifyCoordinatorSessionToken(master, r.Header.Get("Authorization"))
	if !ok {
		return coordinatorTokenClaims{}, http.StatusUnauthorized, "unauthorized"
	}
	sid, run, _ := strings.Cut(claims.SessionID, "\x00")
	if run != g.dispatchRun(sid) {
		return coordinatorTokenClaims{}, http.StatusForbidden, "inactive dispatch"
	}
	claims.SessionID = sid
	hdrPID := strings.TrimSpace(r.Header.Get("X-Solir-Project-Id"))
	if hdrPID != "" && hdrPID != claims.ProjectID {
		return coordinatorTokenClaims{}, http.StatusForbidden, "project scope mismatch"
	}
	hdrSID := strings.TrimSpace(r.Header.Get("X-Solir-Session-Id"))
	if hdrSID != "" && hdrSID != claims.SessionID {
		return coordinatorTokenClaims{}, http.StatusForbidden, "session scope mismatch"
	}
	return claims, 0, ""
}

func (g *Gateway) handleCoordinatorToolsHTTP() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims, statusCode, errMsg := g.authenticateCoordinatorRequest(r)
		if statusCode != 0 {
			http.Error(w, errMsg, statusCode)
			return
		}
		sess := g.sessionSnapshot(claims.SessionID)
		var baseTools []mcp.ToolDef
		switch {
		case g.isProjectMainChatSession(sess):
			if mode, _ := g.turnModes.Load(claims.SessionID); mode == "coordinate" {
				writeCoordinatorJSON(w, http.StatusOK, dispatchTools())
				return
			}
			baseTools = coordinatorToolsList()
		case isGeneralChatSession(sess):
			baseTools = generalChatToolsList()
		default:
			baseTools = projectKnowledgeToolsList()
		}
		pluginTools := g.activePluginToolDefs()
		if len(pluginTools) > 0 {
			baseTools = append(baseTools, pluginTools...)
		}
		writeCoordinatorJSON(w, http.StatusOK, baseTools)
	}
}

func (g *Gateway) handleCoordinatorToolCallHTTP() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims, statusCode, errMsg := g.authenticateCoordinatorRequest(r)
		if statusCode != 0 {
			http.Error(w, errMsg, statusCode)
			return
		}
		var call coordinatorToolCallReq
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&call); err != nil {
			http.Error(w, "invalid tool payload", http.StatusBadRequest)
			return
		}
		res, err := g.executeCoordinatorTool(r.Context(), claims.ProjectID, claims.SessionID, call.Name, call.Input)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		writeCoordinatorJSON(w, http.StatusOK, res)
	}
}

func writeCoordinatorJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(payload); err != nil {
		slog.Debug("encode coordinator json failed", "err", err)
	}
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
	if len(children) > 12 {
		children = children[:12]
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
