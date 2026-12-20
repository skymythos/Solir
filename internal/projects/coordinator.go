package projects

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"

	"github.com/SkyMythos-ai/skybot/internal/piruntime"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

// ErrCoordinatorUnavailable indicates neither a local Agent CLI nor a configured Pi runtime is available.
var ErrCoordinatorUnavailable = errors.New("coordinator runtime unavailable")

// CoordinatorCapabilities declares what runtime controls the active CoordinatorAdapter supports.
type CoordinatorCapabilities struct {
	NativeSteer bool
	MCPTools    bool
	Resume      bool
}

func (c CoordinatorCapabilities) labels() []string {
	out := []string{"stream"}
	if c.MCPTools {
		out = append(out, "mcp_tools")
	} else {
		out = append(out, "rpc_tools")
	}
	if c.Resume {
		out = append(out, "resume")
	}
	if c.NativeSteer {
		out = append(out, "native_steer")
	} else {
		out = append(out, "queue_followup")
	}
	return out
}

// CoordinatorTurnRequest carries everything an adapter needs to run one coordinator turn.
type CoordinatorTurnRequest struct {
	ProjectID       string
	ProjectName     string
	ProjectDir      string
	ProjectStateDir string
	CLIID           string
	BinPath         string
	Model           string
	Effort          string
	Prompt          string
	ResumeSessionID string
	BridgeURL       string
	BridgeToken     string
	ComputerUseMCP  map[string]any
	Env             map[string]string
}

// CoordinatorTurnCallbacks receives normalized real-time events from any coordinator runtime.
type CoordinatorTurnCallbacks struct {
	OnSessionID func(sessionID string)
	OnModel     func(model string)
	OnTextDelta func(delta string)
	OnToolStart func(callID, name, args string)
	OnToolEnd   func(callID, output string, isError bool)
}

// CoordinatorAdapter abstracts any project coordinator engine (claude, codex, agy, qwen, or pi).
type CoordinatorAdapter interface {
	ID() string
	Capabilities() CoordinatorCapabilities
	RunTurn(ctx context.Context, req CoordinatorTurnRequest, cb CoordinatorTurnCallbacks) error
}

// NormalizeCoordinatorPreference normalizes empty or unknown values cleanly to a lowercase engine ID.
func NormalizeCoordinatorPreference(cliID string) string {
	trimmed := strings.TrimSpace(strings.ToLower(cliID))
	if trimmed == "" {
		return "auto"
	}
	return trimmed
}

// ResolveCoordinator selects the project coordinator engine.
// When preferredCLI is "auto" (or empty), local Agent CLIs take priority (claude -> codex -> agy -> qwen) before falling back to Pi.
func ResolveCoordinator(ctx context.Context, userHome, preferredCLI string, envMap map[string]string) (engineID string, binPath string, err error) {
	pref := NormalizeCoordinatorPreference(preferredCLI)

	if pref == "auto" {
		for _, id := range autoCLIOrder {
			if resolvedID, p, rErr := ResolveCLI(ctx, userHome, id); rErr == nil && p != "" {
				return resolvedID, p, nil
			}
		}
		piInfo := piruntime.Resolve(ctx, userHome, envMap)
		if piInfo.Available && piInfo.ModelReady {
			return "pi", piInfo.PiCLIPath, nil
		}
		return "", "", fmt.Errorf(
			"%w: no local Agent CLI (claude / codex / agy / qwen) found and Pi 1.6.1 has no model API key configured; sign in to a local CLI or configure model credentials in Environment",
			ErrCoordinatorUnavailable,
		)
	}

	if pref == "pi" {
		piInfo := piruntime.Resolve(ctx, userHome, envMap)
		if !piInfo.Available {
			return "", "", fmt.Errorf("%w: %s", ErrPiUnavailable, piInfo.Message)
		}
		if !piInfo.ModelReady {
			return "", "", fmt.Errorf("%w: add at least one model provider API key in Environment (ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY)", ErrPiModelUnconfigured)
		}
		return "pi", piInfo.PiCLIPath, nil
	}

	resolvedID, p, rErr := ResolveCLI(ctx, userHome, pref)
	if rErr != nil {
		return "", "", fmt.Errorf("%w: %w", ErrCoordinatorUnavailable, rErr)
	}
	return resolvedID, p, nil
}

// LocalCLICoordinatorAdapter adapts local coding Agent CLIs (claude, codex, agy, qwen) into SkyBot's coordinator contract.
type LocalCLICoordinatorAdapter struct {
	cliID string
}

// NewLocalCLICoordinatorAdapter creates a CoordinatorAdapter for a local coding CLI.
func NewLocalCLICoordinatorAdapter(cliID string) *LocalCLICoordinatorAdapter {
	return &LocalCLICoordinatorAdapter{cliID: strings.TrimSpace(strings.ToLower(cliID))}
}

func (a *LocalCLICoordinatorAdapter) ID() string {
	return a.cliID
}

func (a *LocalCLICoordinatorAdapter) Capabilities() CoordinatorCapabilities {
	return CoordinatorCapabilities{
		NativeSteer: false,
		MCPTools:    true,
		Resume:      true,
	}
}

// validatedCoordinatorTurnRequest is parsed once at RunTurn L0 so CLI arg/cmd builders trust normalized values.
type validatedCoordinatorTurnRequest struct {
	projectID       string
	projectName     string
	projectDir      string
	projectStateDir string
	cliID           string
	binPath         string
	model           string
	effort          string
	prompt          string
	resumeSessionID string
	bridgeURL       string
	bridgeToken     string
	computerUseMCP  map[string]any
	env             map[string]string
}

func parseCoordinatorTurnRequest(req CoordinatorTurnRequest) (validatedCoordinatorTurnRequest, error) {
	binPath := strings.TrimSpace(req.BinPath)
	if binPath == "" {
		return validatedCoordinatorTurnRequest{}, errors.New("coordinator CLI binary path is empty")
	}
	return validatedCoordinatorTurnRequest{
		projectID:       strings.TrimSpace(req.ProjectID),
		projectName:     strings.TrimSpace(req.ProjectName),
		projectDir:      strings.TrimSpace(req.ProjectDir),
		projectStateDir: strings.TrimSpace(req.ProjectStateDir),
		cliID:           strings.TrimSpace(strings.ToLower(req.CLIID)),
		binPath:         binPath,
		model:           normalizeOptionalModel(req.Model),
		effort:          normalizeOptionalEffort(req.Effort),
		prompt:          req.Prompt,
		resumeSessionID: strings.TrimSpace(req.ResumeSessionID),
		bridgeURL:       strings.TrimSpace(req.BridgeURL),
		bridgeToken:     strings.TrimSpace(req.BridgeToken),
		computerUseMCP:  req.ComputerUseMCP,
		env:             req.Env,
	}, nil
}

func (a *LocalCLICoordinatorAdapter) RunTurn(ctx context.Context, req CoordinatorTurnRequest, cb CoordinatorTurnCallbacks) error {
	parsed, err := parseCoordinatorTurnRequest(req)
	if err != nil {
		return err
	}

	sysPrompt := buildCoordinatorSystemPrompt(parsed.projectName, parsed.projectDir, a.cliID)
	args := buildCoordinatorCLIArgs(a.cliID, parsed, sysPrompt)

	cmd := buildCoordinatorCmd(parsed, args)
	stdout, stderr, err := startCoordinatorCmd(a.cliID, cmd)
	if err != nil {
		return err
	}

	var stderrMu sync.Mutex
	var stderrBuf strings.Builder
	var wg sync.WaitGroup
	wg.Add(2)
	go scanCoordinatorStdout(&wg, a.cliID, stdout, cb)
	go drainBoundedStderr(&wg, stderr, &stderrMu, &stderrBuf)

	waitCh := make(chan error, 1)
	go func() {
		wg.Wait()
		waitCh <- cmd.Wait()
	}()

	return awaitCoordinatorCmd(ctx, a.cliID, cmd, waitCh, &stderrMu, &stderrBuf)
}

func buildCoordinatorCmd(req validatedCoordinatorTurnRequest, args []string) *exec.Cmd {
	cmd := exec.Command(req.binPath, args...)
	if req.projectDir != "" {
		cmd.Dir = req.projectDir
	}
	env := append([]string(nil), os.Environ()...)
	for k, v := range req.env {
		env = setEnvPair(env, k, v)
	}
	cmd.Env = env
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	return cmd
}

func startCoordinatorCmd(cliID string, cmd *exec.Cmd) (stdout, stderr io.ReadCloser, err error) {
	stdout, err = cmd.StdoutPipe()
	if err != nil {
		return nil, nil, err
	}
	stderr, err = cmd.StderrPipe()
	if err != nil {
		return nil, nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, nil, fmt.Errorf("failed to start %s coordinator: %w", cliID, err)
	}
	return stdout, stderr, nil
}

func scanCoordinatorStdout(wg *sync.WaitGroup, cliID string, stdout io.Reader, cb CoordinatorTurnCallbacks) {
	defer wg.Done()
	var emittedDelta bool
	var parseMu sync.Mutex
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 16*1024), 4*1024*1024)
	for sc.Scan() {
		line := sc.Text()
		parseMu.Lock()
		parseCoordinatorStreamLine(cliID, line, &emittedDelta, cb)
		parseMu.Unlock()
	}
}

func drainBoundedStderr(wg *sync.WaitGroup, stderr io.Reader, mu *sync.Mutex, dst *strings.Builder) {
	defer wg.Done()
	buf := make([]byte, 4096)
	for {
		n, rErr := stderr.Read(buf)
		if n > 0 {
			mu.Lock()
			if dst.Len() < 32*1024 {
				dst.Write(buf[:n])
			}
			mu.Unlock()
		}
		if rErr != nil {
			return
		}
	}
}

func awaitCoordinatorCmd(ctx context.Context, cliID string, cmd *exec.Cmd, waitCh <-chan error, stderrMu *sync.Mutex, stderrBuf *strings.Builder) error {
	select {
	case wErr := <-waitCh:
		if wErr != nil {
			stderrMu.Lock()
			errTail := strings.TrimSpace(stderrBuf.String())
			stderrMu.Unlock()
			if errTail != "" {
				return fmt.Errorf("%s exit: %w (%s)", cliID, wErr, tailString(errTail, 600))
			}
			return wErr
		}
		return nil
	case <-ctx.Done():
		if cmd.Process != nil {
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
		}
		if wErr := <-waitCh; wErr != nil && ctx.Err() == nil {
			return wErr
		}
		return ctx.Err()
	}
}

func buildCoordinatorSystemPrompt(projectName, workDir, cliID string) string {
	return fmt.Sprintf(
		"You are SkyBot Coordinator (%s) orchestrating project %q at %q.\n"+
			"If the skybot-coordinator MCP tools are available, use `project_dispatch_thread` to delegate code implementation/tests into isolated Git worktree threads, `project_list_threads` / `project_inspect_thread` to monitor diffs, `project_memory_read` / `project_memory_write` for durable decisions, and `project_artifact_write` for deliverables.",
		cliID, projectName, workDir,
	)
}

func skybotExecutablePath() string {
	if custom := strings.TrimSpace(os.Getenv("SKYBOT_BIN")); custom != "" {
		if st, err := os.Stat(custom); err == nil && !st.IsDir() {
			return custom
		}
	}
	if exe, err := os.Executable(); err == nil && exe != "" {
		return exe
	}
	return ""
}

func buildCoordinatorCLIArgs(cliID string, req validatedCoordinatorTurnRequest, sysPrompt string) []string {
	skybotBin := skybotExecutablePath()
	hasBridge := req.bridgeURL != "" && req.bridgeToken != "" && skybotBin != ""

	switch cliID {
	case "claude":
		return buildClaudeCLIArgs(req, sysPrompt, skybotBin, hasBridge)
	case "codex":
		return buildCodexCLIArgs(req, sysPrompt, skybotBin, hasBridge)
	case "agy":
		return buildAgyCLIArgs(req, sysPrompt)
	case "qwen":
		return buildQwenCLIArgs(req, sysPrompt)
	default:
		return []string{req.prompt}
	}
}

func normalizeOptionalModel(raw string) string {
	model := strings.TrimSpace(raw)
	if model == "auto" {
		return ""
	}
	return model
}

func normalizeOptionalEffort(raw string) string {
	effort := strings.TrimSpace(strings.ToLower(raw))
	if effort == "auto" || effort == "default" {
		return ""
	}
	return effort
}

func buildClaudeCLIArgs(req validatedCoordinatorTurnRequest, sysPrompt, skybotBin string, hasBridge bool) []string {
	args := []string{"-p", req.prompt, "--output-format", "stream-json", "--verbose"}
	if req.model != "" {
		args = append(args, "--model", req.model)
	}
	if req.effort != "" {
		args = append(args, "--effort", req.effort)
	}
	if sysPrompt != "" {
		args = append(args, "--append-system-prompt", sysPrompt)
	}
	if (hasBridge || len(req.computerUseMCP) > 0) && req.projectStateDir != "" {
		mcpPath := filepath.Join(req.projectStateDir, "coordinator_mcp.json")
		if err := writeClaudeMCPConfig(mcpPath, skybotBin, req.bridgeURL, req.bridgeToken, hasBridge, req.computerUseMCP); err == nil {
			args = append(args, "--mcp-config", mcpPath)
		}
	}
	if req.resumeSessionID != "" {
		args = append(args, "--resume", req.resumeSessionID)
	}
	return args
}

func buildCodexCLIArgs(req validatedCoordinatorTurnRequest, sysPrompt, skybotBin string, hasBridge bool) []string {
	combined := req.prompt
	if req.resumeSessionID == "" && sysPrompt != "" {
		combined = sysPrompt + "\n\n" + req.prompt
	}
	args := []string{"exec", "--json", "--skip-git-repo-check"}
	if req.resumeSessionID != "" {
		args = []string{"exec", "resume", "--json", "--skip-git-repo-check"}
	}
	if hasBridge {
		cmdLit, _ := json.Marshal(skybotBin)
		argsLit, _ := json.Marshal([]string{"coordinator-mcp", "--bridge-url", req.bridgeURL, "--bridge-token", req.bridgeToken})
		args = append(args,
			"-c", "mcp_servers.skybot_coordinator.command="+string(cmdLit),
			"-c", "mcp_servers.skybot_coordinator.args="+string(argsLit),
		)
	}
	if len(req.computerUseMCP) > 0 {
		if cuaCmd, ok := req.computerUseMCP["command"].(string); ok && cuaCmd != "" {
			cmdLit, _ := json.Marshal(cuaCmd)
			args = append(args, "-c", "mcp_servers.cua_driver.command="+string(cmdLit))
			if cuaArgs, ok := req.computerUseMCP["args"].([]string); ok {
				argsLit, _ := json.Marshal(cuaArgs)
				args = append(args, "-c", "mcp_servers.cua_driver.args="+string(argsLit))
			}
		}
	}
	if req.model != "" {
		args = append(args, "-m", req.model)
	}
	if req.effort != "" {
		args = append(args, "-c", fmt.Sprintf("model_reasoning_effort=%q", req.effort))
	}
	if req.resumeSessionID != "" {
		return append(args, req.resumeSessionID, combined)
	}
	return append(args, combined)
}

func buildAgyCLIArgs(req validatedCoordinatorTurnRequest, sysPrompt string) []string {
	combined := sysPrompt + "\n\n" + req.prompt
	args := []string{"-p", combined, "--output-format", "stream-json"}
	wireModel, wireEffort := tools.ResolveAgyModelVariant(req.model, req.effort)
	if wireModel != "" {
		args = append(args, "--model", wireModel)
	}
	if wireEffort != "" {
		args = append(args, "--effort", wireEffort)
	}
	if req.resumeSessionID != "" {
		args = append(args, "--conversation", req.resumeSessionID)
	}
	return args
}

func buildQwenCLIArgs(req validatedCoordinatorTurnRequest, sysPrompt string) []string {
	combined := sysPrompt + "\n\n" + req.prompt
	args := []string{"-p", combined, "-o", "stream-json"}
	if req.model != "" {
		args = append(args, "-m", req.model)
	}
	if req.resumeSessionID != "" {
		args = append(args, "-r", req.resumeSessionID)
	}
	return args
}

func writeClaudeMCPConfig(path, skybotBin, bridgeURL, bridgeToken string, includeBridge bool, cuaMCP map[string]any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	servers := map[string]any{}
	if includeBridge {
		servers["skybot-coordinator"] = map[string]any{
			"command": skybotBin,
			"args":    []string{"coordinator-mcp", "--bridge-url", bridgeURL, "--bridge-token", bridgeToken},
		}
	}
	if len(cuaMCP) > 0 {
		servers["cua-driver"] = cuaMCP
	}
	payload, err := json.MarshalIndent(map[string]any{
		"mcpServers": servers,
	}, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, payload, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// coordinatorStreamRecord is the typed L0 schema for CLI stream-json lines,
// eliminating map[string]any runtime type assertions across L2/L3 stream handlers.
type coordinatorStreamRecord struct {
	Type           string                    `json:"type"`
	SessionID      string                    `json:"session_id"`
	ThreadID       string                    `json:"thread_id"`
	ConversationID string                    `json:"conversation_id"`
	Model          string                    `json:"model"`
	Message        *coordinatorStreamMessage `json:"message"`
	Event          *coordinatorInnerEvent    `json:"event"`
	Item           *coordinatorStreamItem    `json:"item"`
	Result         string                    `json:"result"`
	Delta          json.RawMessage           `json:"delta"`
	Text           string                    `json:"text"`
	Content        json.RawMessage           `json:"content"`
}

type coordinatorStreamMessage struct {
	Model   string          `json:"model"`
	Content json.RawMessage `json:"content"`
}

type coordinatorInnerEvent struct {
	Delta coordinatorTextDelta `json:"delta"`
}

type coordinatorTextDelta struct {
	Text string `json:"text"`
}

type coordinatorContentBlock struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Input     json.RawMessage `json:"input"`
	ToolUseID string          `json:"tool_use_id"`
	IsError   bool            `json:"is_error"`
	Content   json.RawMessage `json:"content"`
}

type coordinatorStreamItem struct {
	Type             string          `json:"type"`
	ID               string          `json:"id"`
	Text             string          `json:"text"`
	Tool             string          `json:"tool"`
	Name             string          `json:"name"`
	Status           string          `json:"status"`
	AggregatedOutput string          `json:"aggregated_output"`
	ExitCode         *int            `json:"exit_code"`
	Arguments        json.RawMessage `json:"arguments"`
	Command          json.RawMessage `json:"command"`
	Result           json.RawMessage `json:"result"`
}

func parseCoordinatorStreamLine(cliID, rawLine string, emittedDelta *bool, cb CoordinatorTurnCallbacks) {
	_ = cliID
	trimmed := strings.TrimSpace(rawLine)
	if trimmed == "" {
		return
	}

	var rec coordinatorStreamRecord
	if err := json.Unmarshal([]byte(trimmed), &rec); err != nil {
		// Non-JSON line fallback (supports plain-text CLI outputs and simple mock CLIs).
		emitTextDelta(rawLine+"\n", emittedDelta, cb)
		return
	}

	emitCoordinatorMetadata(rec, cb)
	dispatchCoordinatorStreamRecord(rec, emittedDelta, cb)
}

func dispatchCoordinatorStreamRecord(rec coordinatorStreamRecord, emittedDelta *bool, cb CoordinatorTurnCallbacks) {
	switch rec.Type {
	case "assistant", "user":
		handleAssistantOrUserEvent(rec, emittedDelta, cb)
	case "stream_event":
		if rec.Event != nil {
			emitTextDelta(rec.Event.Delta.Text, emittedDelta, cb)
		}
	case "content_block_delta":
		var delta coordinatorTextDelta
		if json.Unmarshal(rec.Delta, &delta) == nil {
			emitTextDelta(delta.Text, emittedDelta, cb)
		}
	case "item.started", "item.completed":
		if rec.Item != nil {
			handleCodexItemEvent(rec.Type, *rec.Item, emittedDelta, cb)
		}
	case "result":
		if !*emittedDelta {
			emitTextDelta(rec.Result, emittedDelta, cb)
		}
	default:
		handleDefaultStreamEvent(rec, emittedDelta, cb)
	}
}

func emitTextDelta(txt string, emittedDelta *bool, cb CoordinatorTurnCallbacks) {
	if txt == "" {
		return
	}
	*emittedDelta = true
	if cb.OnTextDelta != nil {
		cb.OnTextDelta(txt)
	}
}

func emitCoordinatorMetadata(rec coordinatorStreamRecord, cb CoordinatorTurnCallbacks) {
	if cb.OnSessionID != nil {
		for _, candidate := range []string{rec.SessionID, rec.ThreadID, rec.ConversationID} {
			if sid := strings.TrimSpace(candidate); sid != "" {
				cb.OnSessionID(sid)
				break
			}
		}
	}
	if model := strings.TrimSpace(rec.Model); model != "" && cb.OnModel != nil {
		cb.OnModel(model)
	}
}

func handleAssistantOrUserEvent(rec coordinatorStreamRecord, emittedDelta *bool, cb CoordinatorTurnCallbacks) {
	if rec.Message != nil {
		if rec.Message.Model != "" && cb.OnModel != nil {
			cb.OnModel(rec.Message.Model)
		}
		handleMessageContentBlocks(rec.Message.Content, emittedDelta, cb)
		return
	}
	handleMessageContentBlocks(rec.Content, emittedDelta, cb)
}

func handleDefaultStreamEvent(rec coordinatorStreamRecord, emittedDelta *bool, cb CoordinatorTurnCallbacks) {
	if txt := decodeJSONString(rec.Delta); txt != "" {
		emitTextDelta(txt, emittedDelta, cb)
		return
	}
	if rec.Text != "" {
		emitTextDelta(rec.Text, emittedDelta, cb)
		return
	}
	if txt := decodeJSONString(rec.Content); txt != "" {
		emitTextDelta(txt, emittedDelta, cb)
	}
}

func handleMessageContentBlocks(raw json.RawMessage, emittedDelta *bool, cb CoordinatorTurnCallbacks) {
	var blocks []coordinatorContentBlock
	if len(raw) == 0 || json.Unmarshal(raw, &blocks) != nil {
		return
	}
	for _, blk := range blocks {
		handleContentBlock(blk, emittedDelta, cb)
	}
}

func handleContentBlock(blk coordinatorContentBlock, emittedDelta *bool, cb CoordinatorTurnCallbacks) {
	switch blk.Type {
	case "text":
		emitTextDelta(blk.Text, emittedDelta, cb)
	case "tool_use":
		if blk.Name != "" && cb.OnToolStart != nil {
			cb.OnToolStart(blk.ID, blk.Name, rawJSONOrNull(blk.Input))
		}
	case "tool_result":
		if blk.ToolUseID != "" && cb.OnToolEnd != nil {
			outText := decodeBlockContentText(blk.Content)
			cb.OnToolEnd(blk.ToolUseID, tailString(outText, 1200), blk.IsError)
		}
	}
}

func handleCodexItemEvent(evType string, item coordinatorStreamItem, emittedDelta *bool, cb CoordinatorTurnCallbacks) {
	switch item.Type {
	case "agent_message":
		if evType == "item.completed" {
			emitTextDelta(item.Text, emittedDelta, cb)
		}
	case "mcp_tool_call", "command_execution":
		handleCodexToolEvent(evType, item, cb)
	}
}

func resolveCodexToolOutcome(item coordinatorStreamItem) (string, bool) {
	outText := decodeBlockContentText(item.Result)
	if outText == "" {
		outText = item.AggregatedOutput
	}
	isErr := item.Status == "failed"
	if !isErr {
		return outText, false
	}
	if item.Type == "command_execution" && isBenignSearchExit(item, outText) {
		return "(no matches)", false
	}
	if strings.TrimSpace(outText) == "" && item.ExitCode != nil {
		return fmt.Sprintf("exit code %d", *item.ExitCode), true
	}
	return outText, true
}

func handleCodexToolEvent(evType string, item coordinatorStreamItem, cb CoordinatorTurnCallbacks) {
	name := resolveCodexToolName(item)
	if evType == "item.started" && cb.OnToolStart != nil {
		argsRaw := item.Arguments
		if len(bytes.TrimSpace(argsRaw)) == 0 {
			argsRaw = item.Command
		}
		cb.OnToolStart(item.ID, name, rawJSONOrNull(argsRaw))
		return
	}
	if evType == "item.completed" && cb.OnToolEnd != nil {
		outText, isErr := resolveCodexToolOutcome(item)
		cb.OnToolEnd(item.ID, tailString(outText, 1200), isErr)
	}
}

func unwrapShellCommand(cmd string) string {
	trimmed := strings.TrimSpace(cmd)
	for _, prefix := range []string{"/bin/zsh -lc ", "/bin/bash -lc ", "/bin/sh -c ", "zsh -lc ", "bash -lc ", "sh -c "} {
		if after, ok := strings.CutPrefix(trimmed, prefix); ok {
			trimmed = strings.TrimSpace(after)
			break
		}
	}
	if len(trimmed) >= 2 {
		first, last := trimmed[0], trimmed[len(trimmed)-1]
		if (first == '\'' && last == '\'') || (first == '"' && last == '"') {
			return strings.TrimSpace(trimmed[1 : len(trimmed)-1])
		}
	}
	return trimmed
}

func formatCommandToolName(cmd string) string {
	cleaned := unwrapShellCommand(cmd)
	if cleaned == "" {
		return "command"
	}
	runes := []rune(cleaned)
	if len(runes) > 64 {
		return string(runes[:63]) + "…"
	}
	return cleaned
}

func isBenignSearchExit(item coordinatorStreamItem, outText string) bool {
	if strings.TrimSpace(outText) != "" || item.ExitCode == nil || *item.ExitCode != 1 {
		return false
	}
	cmd := unwrapShellCommand(decodeJSONString(item.Command))
	for _, prefix := range []string{"rg ", "grep ", "git grep ", "test ", "[ "} {
		if strings.HasPrefix(cmd, prefix) {
			return true
		}
	}
	return false
}

func resolveCodexToolName(item coordinatorStreamItem) string {
	if item.Tool != "" {
		return item.Tool
	}
	if item.Name != "" {
		return item.Name
	}
	if item.Type == "command_execution" {
		return formatCommandToolName(decodeJSONString(item.Command))
	}
	return ""
}

func decodeJSONString(raw json.RawMessage) string {
	var s string
	if len(raw) == 0 || json.Unmarshal(raw, &s) != nil {
		return ""
	}
	return s
}

func rawJSONOrNull(raw json.RawMessage) string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return "null"
	}
	return string(trimmed)
}

func decodeBlockContentText(raw json.RawMessage) string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return ""
	}
	if s := decodeJSONString(trimmed); s != "" {
		return s
	}
	var items []coordinatorTextDelta
	if json.Unmarshal(trimmed, &items) == nil {
		parts := make([]string, 0, len(items))
		for _, it := range items {
			if it.Text != "" {
				parts = append(parts, it.Text)
			}
		}
		return strings.Join(parts, "\n")
	}
	var single coordinatorTextDelta
	if json.Unmarshal(trimmed, &single) == nil {
		if single.Text != "" {
			return single.Text
		}
		return string(trimmed)
	}
	return ""
}
