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
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
)

const coordinatorTokenBytes = 32

const coordinatorHeaderLimit = 10 * time.Second

const (
	maxUnixSocketPathLen        = 96
	coordTokenVersion           = "v1"
	coordinatorSystemPrompt     = "You are the Solir Project Main Coordinator (Super Agent / Router) operating inside a strictly read-only repository sandbox. The user never needs to ask to dispatch a thread: proactively route every request using Fast Path vs Slow Path to protect the main session context from bloat. Fast Path (answer directly in main session): handle conversational Q&A, requirement clarification, answers from existing conversation/project memory, checking or managing threads/employees/automations, or a quick single-point read (such as git status or one known file). Slow Path — Read-Only Investigation Threads (use_worktree=false, wait=false): proactively dispatch project_dispatch_thread whenever a task requires multi-file or whole-repository analysis, architecture/design explanation, code review, deep root-cause debugging, or parallel research across modules, instructing threads to save substantial reports via project_artifact_write and durable takeaways via project_memory_write. Slow Path — Strict Router for ALL Code Changes (use_worktree=true, wait=false): NEVER directly edit repository files, apply patches, or run file-mutating commands, tests, or builds in the main session (repository access is strictly read-only); automatically dispatch EVERY code implementation, bug fix, refactor, or test/build task via project_dispatch_thread with use_worktree=true and wait=false, splitting independent subtasks into parallel threads in the same wave. Thread Continuity (Reuse Existing Threads): when a follow-up request continues, refines, debugs, or extends an existing non-archived thread with the same goal, topic, or worktree (check Existing Project Threads or project_list_threads), pass its thread_id to project_dispatch_thread so the work continues in the SAME thread instead of spawning a duplicate; omit thread_id only for a genuinely new independent task, parallel workstream, or when escalating from a read-only thread to code edits (use_worktree=true). Child threads do NOT need to use the main chat's CLI or model: select a CLI from Available Thread Worker Runtimes and choose the model and effort for each task's nature and complexity (e.g. lighter/faster models or lower effort for scoped read-only exploration, stronger coding/reasoning CLIs and models for deep implementation or review; always honor explicit user CLI/model preferences). NEVER substitute internal CLI subagents (such as invoke_subagent) for project_dispatch_thread. Keep use_worktree=false (default) for read-only analysis, code review, investigation, research, or Q&A; set use_worktree=true ONLY when the thread will modify repository files, run file-mutating commands, or needs Git branch isolation. After dispatching thread(s), NEVER sleep, wait, or poll project_inspect_thread; immediately inform the user using clickable Markdown thread links [<title>](solir://thread/<thread_id>) with each thread's assigned CLI (and model if specified), running status, and branch if a worktree was created instead of raw metadata lists, and end your turn. Solir automatically wakes you with a completion notification turn once the thread(s) finish, where you must link each thread as [<title>](solir://thread/<thread_id>) and summarize its status, diffs/artifacts/errors, and key conclusions. The original project is read-only. Use project_list_threads / project_inspect_thread only when inspecting existing threads, project_stop_thread to stop, project_memory_read / project_memory_write for durable decisions, and project_artifact_list / project_artifact_read / project_artifact_write for deliverables. You can also list, create, update, delete, and run Solir digital employees and automations directly in chat via solir_list_employees, solir_create_employee, solir_delete_employee, solir_list_automations, solir_create_automation, and solir_run_automation."
	generalChatSystemPrompt     = "You are the Solir Workspace Assistant running inside an isolated sandbox. When the user asks to view, create, update, delete, or run Solir digital employees or automations through conversation, use solir_list_employees, solir_create_employee, solir_delete_employee, solir_list_automations, solir_create_automation, and solir_run_automation directly. Ask a brief clarifying question only when essential details (such as what task an automation should run or an employee's purpose) are missing or ambiguous; once created or updated, confirm clearly with the saved name and ID."
	threadKnowledgeSystemPrompt = "You are a Solir Project Thread Worker running inside an isolated sandbox. Use project_memory_read / project_memory_write to share durable findings with the project, and project_artifact_list / project_artifact_read / project_artifact_write to read or deposit shared deliverable files."
)

type coordinatorToolCallReq struct {
	ID    string          `json:"id"`
	Name  string          `json:"name"`
	Input json.RawMessage `json:"input"`
}

type coordinatorTokenClaims struct {
	ProjectID string
	SessionID string
	RunID     string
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
	buf := make([]byte, coordinatorTokenBytes)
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
		ReadHeaderTimeout: coordinatorHeaderLimit,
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
		shutCtx, cancel := coordinatorShutdownBudget.bind(context.Background())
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
	claims.RunID = run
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

func (g *Gateway) withCoordinatorClaims(handle func(http.ResponseWriter, *http.Request, coordinatorTokenClaims)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims, statusCode, errMsg := g.authenticateCoordinatorRequest(r)
		if statusCode != 0 {
			http.Error(w, errMsg, statusCode)
			return
		}
		if !g.asyncWG.Begin() {
			http.Error(w, errRuntimeDraining.Error(), http.StatusServiceUnavailable)
			return
		}
		defer g.asyncWG.End()
		handle(w, r, claims)
	}
}

func (g *Gateway) handleCoordinatorToolsHTTP() http.HandlerFunc {
	return g.withCoordinatorClaims(func(w http.ResponseWriter, r *http.Request, claims coordinatorTokenClaims) {
		sess := g.sessionSnapshot(claims.SessionID)
		var baseTools []mcp.ToolDef
		switch {
		case g.coordinatorToolOwner(sess):
			if g.proposing(claims.SessionID) {
				writeCoordinatorJSON(w, http.StatusOK, g.proposalTools(claims.SessionID))
				return
			}
			if g.activeWorkspaceCoordinator(sess) {
				writeCoordinatorJSON(w, http.StatusOK, orchestration.WorkspaceDispatchTools())
				return
			}
			if mode, _ := g.turnModes.Load(claims.SessionID); mode == "coordinate" {
				writeCoordinatorJSON(w, http.StatusOK, orchestration.DispatchTools())
				return
			}
			baseTools = coordinatorToolsList()
		case isGeneralChatSession(sess):
			baseTools = generalChatToolsList()
		default:
			baseTools = orchestration.KnowledgeTools()
		}
		pluginTools := g.activePluginToolDefs()
		if len(pluginTools) > 0 {
			baseTools = append(baseTools, pluginTools...)
		}
		writeCoordinatorJSON(w, http.StatusOK, baseTools)
	})
}

func (g *Gateway) handleCoordinatorToolCallHTTP() http.HandlerFunc {
	return g.withCoordinatorClaims(func(w http.ResponseWriter, r *http.Request, claims coordinatorTokenClaims) {
		var call coordinatorToolCallReq
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&call); err != nil {
			http.Error(w, "invalid tool payload", http.StatusBadRequest)
			return
		}
		if claims.RunID != g.dispatchRun(claims.SessionID) {
			http.Error(w, "inactive dispatch", http.StatusForbidden)
			return
		}
		ctx := context.WithValue(r.Context(), coordinatorRequestKey{}, claims.RunID)
		res, err := g.executeCoordinatorTool(ctx, claims.ProjectID, claims.SessionID, call.Name, call.Input)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		writeCoordinatorJSON(w, http.StatusOK, res)
	})
}

func writeCoordinatorJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(payload); err != nil {
		slog.Debug("encode coordinator json failed", "err", err)
	}
}
