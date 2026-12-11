package clef

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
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

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const (
	maxUnixSocketPathLen        = 96
	coordinatorSystemPrompt     = "You are the Solir Project Main Coordinator running inside an isolated sandbox. For parallelizable implementation tasks, dispatch isolated Git worktree thread sessions with project_dispatch_thread (use wait=false for parallel fan-out across independent tasks, or wait=true for sequential steps). Monitor with project_list_threads / project_inspect_thread, stop with project_stop_thread, and merge completed worktrees with project_merge_thread. Maintain shared project memory (project_memory_read / project_memory_write) and deposit deliverable artifacts (project_artifact_list / project_artifact_read / project_artifact_write)."
	threadKnowledgeSystemPrompt = "You are a Solir Project Thread Worker running inside an isolated sandbox. Use project_memory_read / project_memory_write to share durable findings with the project, and project_artifact_list / project_artifact_read / project_artifact_write to read or deposit shared deliverable files."
)

type coordRunConfig struct {
	SocketPath   string
	BinaryPath   string
	Token        string
	ProjectID    string
	SessionID    string
	IsMainChat   bool
	SystemPrompt string
}

type coordinatorToolCallReq struct {
	ID    string          `json:"id"`
	Name  string          `json:"name"`
	Input json.RawMessage `json:"input"`
}

func (g *Gateway) coordinatorToken() string {
	g.coordMu.Lock()
	defer g.coordMu.Unlock()
	return g.coordToken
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
	mux.HandleFunc("GET /tools", g.handleCoordinatorToolsHTTP(tok))
	mux.HandleFunc("POST /tool", g.handleCoordinatorToolCallHTTP(tok))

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

func authorizeCoordinatorReq(r *http.Request, expectedToken string) bool {
	want := "Bearer " + expectedToken
	got := strings.TrimSpace(r.Header.Get("Authorization"))
	return len(got) == len(want) && subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}

func (g *Gateway) handleCoordinatorToolsHTTP(tok string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !authorizeCoordinatorReq(r, tok) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		sessionID := strings.TrimSpace(r.Header.Get("X-Solir-Session-Id"))
		if sessionID == "" || isProjectMainChatSession(g.sessionSnapshot(sessionID)) {
			writeCoordinatorJSON(w, http.StatusOK, coordinatorToolsList())
			return
		}
		writeCoordinatorJSON(w, http.StatusOK, projectKnowledgeToolsList())
	}
}

func (g *Gateway) handleCoordinatorToolCallHTTP(tok string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !authorizeCoordinatorReq(r, tok) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		var call coordinatorToolCallReq
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&call); err != nil {
			http.Error(w, "invalid tool payload", http.StatusBadRequest)
			return
		}
		projectID := strings.TrimSpace(r.Header.Get("X-Solir-Project-Id"))
		sessionID := strings.TrimSpace(r.Header.Get("X-Solir-Session-Id"))
		res, err := g.executeCoordinatorTool(r.Context(), projectID, sessionID, call.Name, call.Input)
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

func isProjectMainChatSession(sess *clefpb.Session) bool {
	if sess == nil {
		return false
	}
	return strings.TrimSpace(sess.GetProjectId()) != "" &&
		strings.TrimSpace(sess.GetParentSessionId()) == "" &&
		sess.GetWorktreeMode() != "worktree"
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
	if sess == nil || strings.TrimSpace(sess.GetProjectId()) == "" {
		return coordRunConfig{}, nil, nil
	}
	binPath, err := g.resolveCoordinatorBinary()
	if err != nil {
		return coordRunConfig{}, nil, err
	}
	sockPath, tok, err := g.ensureCoordinatorBridge()
	if err != nil {
		return coordRunConfig{}, nil, err
	}
	isMain := isProjectMainChatSession(sess)
	sysPrompt := threadKnowledgeSystemPrompt
	if isMain {
		sysPrompt = coordinatorSystemPrompt
	}
	if g.cfg.Projects != nil {
		if knowledge := g.cfg.Projects.BuildProjectKnowledgePromptSection(sess.GetProjectId()); knowledge != "" {
			sysPrompt = sysPrompt + "\n\n" + knowledge
		}
	}
	cfg := coordRunConfig{
		SocketPath:   sockPath,
		BinaryPath:   binPath,
		Token:        tok,
		ProjectID:    sess.GetProjectId(),
		SessionID:    sess.GetId(),
		IsMainChat:   isMain,
		SystemPrompt: sysPrompt,
	}
	mcpEntry := map[string]any{
		"solir-coordinator": map[string]any{
			"command": binPath,
			"args": []string{
				"coordinator-mcp",
				"--socket", sockPath,
				"--project-id", sess.GetProjectId(),
				"--session-id", sess.GetId(),
			},
		},
	}
	return cfg, mcpEntry, nil
}

func coordinatorToolsPromptList(isMainChat bool) string {
	var b strings.Builder
	if isMainChat {
		b.WriteString("- project_dispatch_thread: {\"title\":\"...\",\"prompt\":\"...\",\"cli\":\"...\",\"use_worktree\":true,\"wait\":true}\n")
		b.WriteString("- project_list_threads: {}\n")
		b.WriteString("- project_inspect_thread: {\"thread_id\":\"...\"}\n")
		b.WriteString("- project_stop_thread: {\"thread_id\":\"...\"}\n")
		b.WriteString("- project_merge_thread: {\"thread_id\":\"...\",\"commit_message\":\"...\",\"cleanup_worktree\":false}\n")
	}
	b.WriteString("- project_memory_read: {}\n")
	b.WriteString("- project_memory_write: {\"content\":\"...\",\"mode\":\"append\"}\n")
	b.WriteString("- project_artifact_list: {}\n")
	b.WriteString("- project_artifact_read: {\"path\":\"...\"}\n")
	b.WriteString("- project_artifact_write: {\"path\":\"...\",\"title\":\"...\",\"content\":\"...\"}")
	return b.String()
}

func buildCoordinatorPromptForCLI(toolID string, cfg coordRunConfig) string {
	cli := strings.ToLower(strings.TrimSpace(toolID))
	if cli == "claude" || cli == "codex" || cfg.BinaryPath == "" || cfg.SocketPath == "" {
		return cfg.SystemPrompt
	}
	return fmt.Sprintf(
		"%s\n\nSolir Project Coordinator Bridge (SOLIR_COORDINATOR_TOKEN is already set in env):\n"+
			"If MCP coordinator tools are not directly attached to your runtime, invoke them via your shell tool:\n"+
			"%q coordinator-call --socket %q --project-id %q --session-id %q --tool <tool_name> --input '<json>'\n"+
			"Available <tool_name> values:\n%s",
		cfg.SystemPrompt,
		cfg.BinaryPath,
		cfg.SocketPath,
		cfg.ProjectID,
		cfg.SessionID,
		coordinatorToolsPromptList(cfg.IsMainChat),
	)
}
