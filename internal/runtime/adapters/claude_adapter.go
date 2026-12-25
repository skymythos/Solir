package adapters

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type ClaudeAdapter struct {
	EmbeddedApps

	driver      sandbox.Driver
	stdinStream bool

	mu         sync.Mutex
	closed     bool
	sessions   map[string]*activeClaudeSession
	sessionIDs map[string]string
}

type activeClaudeSession struct {
	dropped          bool
	cancel           context.CancelFunc
	expirePrediction func()
	stdinMu          sync.Mutex
	stdin            io.WriteCloser
	stdinOpen        bool
	ctrlMu           sync.Mutex
	pendingControls  map[string]claudePendingControl
}

type claudeUserLine struct {
	Type    string            `json:"type"`
	Message claudeUserMessage `json:"message"`
}

type claudeUserMessage struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}

type claudeNDJSONRecord struct {
	ParentToolUseID string                      `json:"parent_tool_use_id"`
	UUID            string                      `json:"uuid"`
	Type            string                      `json:"type"`
	Subtype         string                      `json:"subtype"`
	SessionID       string                      `json:"session_id"`
	RequestID       string                      `json:"request_id"`
	Request         *claudeControlRequestBody   `json:"request"`
	Model           string                      `json:"model"`
	Suggestion      string                      `json:"suggestion"`
	Result          string                      `json:"result"`
	IsError         bool                        `json:"is_error"`
	TotalCostUSD    float64                     `json:"total_cost_usd"`
	Usage           *claudeUsage                `json:"usage"`
	ModelUsage      map[string]claudeModelUsage `json:"modelUsage"`
	Delta           *claudeDelta                `json:"delta"`
	Event           *claudeStreamEvent          `json:"event"`
	Message         *claudeMessage              `json:"message"`
	Error           *claudeErrorBody            `json:"error"`
}

type claudeStreamEvent struct {
	Type  string       `json:"type"`
	Delta *claudeDelta `json:"delta"`
	Usage *claudeUsage `json:"usage"`
}

type claudeDelta struct {
	Type     string `json:"type"`
	Text     string `json:"text"`
	Thinking string `json:"thinking"`
}

type claudeMessage struct {
	Model   string               `json:"model"`
	Usage   *claudeUsage         `json:"usage"`
	Content []claudeContentBlock `json:"content"`
}

type claudeContentBlock struct {
	Type      string          `json:"type"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Text      string          `json:"text"`
	Thinking  string          `json:"thinking"`
	Input     json.RawMessage `json:"input"`
	ToolUseID string          `json:"tool_use_id"`
	IsError   bool            `json:"is_error"`
	Content   json.RawMessage `json:"content"`
}

type claudeUsage struct {
	InputTokens              int64 `json:"input_tokens"`
	OutputTokens             int64 `json:"output_tokens"`
	CacheReadInputTokens     int64 `json:"cache_read_input_tokens"`
	CacheCreationInputTokens int64 `json:"cache_creation_input_tokens"`
}

type claudeModelUsage struct {
	InputTokens              int64   `json:"inputTokens"`
	OutputTokens             int64   `json:"outputTokens"`
	CacheReadInputTokens     int64   `json:"cacheReadInputTokens"`
	CacheCreationInputTokens int64   `json:"cacheCreationInputTokens"`
	CostUSD                  float64 `json:"costUSD"`
}

type claudeErrorBody struct {
	Type    string `json:"type"`
	Message string `json:"message"`
}

type claudeTodoInput struct {
	Todos []claudeTodoItem `json:"todos"`
}

type claudeTodoItem struct {
	ID         string `json:"id"`
	Content    string `json:"content"`
	Status     string `json:"status"`
	ActiveForm string `json:"activeForm"`
}

type claudeTaskInput struct {
	Description  string `json:"description"`
	Prompt       string `json:"prompt"`
	SubagentType string `json:"subagent_type"`
	Model        string `json:"model"`
}

type claudePendingTool struct {
	input     json.RawMessage
	diff      *CanonicalEvent
	title     string
	toolKind  string
	command   string
	filePath  string
	startedAt time.Time
}

type claudeTurnState struct {
	suggestion       string
	predictionTimer  *time.Timer
	resultID         string
	model            string
	claudeSessionID  string
	streamedText     strings.Builder
	assistantText    strings.Builder
	resultText       string
	sawTextDelta     bool
	sawThinkingDelta bool
	separateThinking bool
	completed        bool
	inputTokens      int64
	outputTokens     int64
	cacheReadTokens  int64
	cacheWriteTokens int64
	costUSD          float64
	turnErr          error
	subagents        map[string]SubagentEvent
	pendingTools     map[string]claudePendingTool
}

func NewClaudeAdapter(driver sandbox.Driver) *ClaudeAdapter {
	return NewClaudeAdapterWithStdinStream(driver, true)
}

func NewClaudeAdapterWithStdinStream(driver sandbox.Driver, stdinStream bool) *ClaudeAdapter {
	return &ClaudeAdapter{
		driver:      driver,
		stdinStream: stdinStream,
		sessions:    make(map[string]*activeClaudeSession),
		sessionIDs:  make(map[string]string),
	}
}

func (a *ClaudeAdapter) SupportsTool(toolID string) bool {
	return normalizeToolID(toolID) == "claude"
}

func (a *ClaudeAdapter) RunTurn(ctx context.Context, req TurnRequest, sink EventSink) (TurnResult, error) {
	if a.driver == nil {
		return TurnResult{}, ErrMissingDriver
	}
	parsed, err := parseTurnRequest(req, sink)
	parsed.apps = a
	if err != nil {
		return TurnResult{}, err
	}
	if a.isClosed() {
		return TurnResult{}, ErrAdapterClosed
	}

	runCtx, abort := context.WithCancelCause(ctx)
	runCancel := func() { abort(context.Canceled) }
	defer runCancel()

	resumeID := claudeResumeID(&parsed)
	if parsed.thread == nil {
		resumeID = a.lookupClaudeSessionID(parsed.sessionID)
	}
	if !validClaudeID(resumeID) {
		resumeID = ""
	}
	if resumeID != "" && parsed.resumePrompt != "" {
		parsed.prompt = parsed.resumePrompt
	}
	args := buildClaudeArgs(&parsed, a.stdinStream, resumeID)
	prepared, err := a.driver.Prepare(runCtx, parsed.execSpec(args))
	if err != nil {
		return TurnResult{}, fmt.Errorf("prepare claude command: %w", err)
	}
	defer runCleanup(prepared)

	stdin, stdout, stderr, err := openCommandPipes(prepared)
	if err != nil {
		return TurnResult{}, err
	}
	if err := prepared.Cmd.Start(); err != nil {
		closeQuietly(stdin, "claude stdin")
		closeQuietly(stdout, "claude stdout")
		closeQuietly(stderr, "claude stderr")
		return TurnResult{}, fmt.Errorf("start claude process: %w", err)
	}

	sess := &activeClaudeSession{
		cancel:           runCancel,
		expirePrediction: func() { abort(errClaudePredictionExpired) },
		stdin:            stdin,
		stdinOpen:        a.stdinStream,
	}
	if err := a.registerSession(parsed.sessionID, sess); err != nil {
		runCancel()
		sess.closeStdin()
		drainAndWaitFailedStart(stdout, stderr, prepared)
		return TurnResult{}, err
	}
	defer a.unregisterSession(parsed.sessionID, sess)

	return a.executeClaudeTurn(runCtx, &parsed, prepared, sess, stdout, stderr)
}

func (a *ClaudeAdapter) executeClaudeTurn(
	runCtx context.Context,
	parsed *parsedTurnRequest,
	prepared *sandbox.PreparedCmd,
	sess *activeClaudeSession,
	stdout io.ReadCloser,
	stderr io.ReadCloser,
) (TurnResult, error) {
	if a.stdinStream {
		if steerErr := sess.writeSteer(parsed.prompt, parsed.images...); steerErr != nil {
			sess.closeStdin()
		}
	}
	if !a.stdinStream {
		closeQuietly(sess.stdin, "claude stdin")
	}

	startEv := parsed.baseEvent(EventTurnStarted)
	startEv.Model = parsed.model
	parsed.sink(startEv)

	stderrRing := newCappedRing(defaultStderrCap)
	stderrDone := make(chan struct{})
	go func() {
		defer close(stderrDone)
		drainStderr(stderr, func() func(string) string { return parsed.scrub }, stderrRing)
	}()

	state := &claudeTurnState{
		model:        parsed.model,
		subagents:    make(map[string]SubagentEvent),
		pendingTools: make(map[string]claudePendingTool),
	}
	scanErr := consumeClaudeStream(stdout, parsed, state, sess)
	sess.closeStdin()
	<-stderrDone
	waitErr := prepared.Cmd.Wait()

	result, err := state.finishClaudeStream(runCtx, parsed, stderrRing, scanErr, waitErr)
	if err != nil || !state.completed || !validClaudeID(state.claudeSessionID) {
		a.DropSession(parsed.sessionID)
		return result, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.closed && a.sessions[parsed.sessionID] == sess && !sess.dropped {
		a.sessionIDs[parsed.sessionID] = state.claudeSessionID
		result.Predict = a.predictor(parsed.sessionID, state.claudeSessionID, state.suggestion)
		result.Thread = parsed.completedThread(state.claudeSessionID, firstNonEmpty(state.resultID, "run:"+parsed.runID))
	}
	return result, nil
}

func (a *ClaudeAdapter) RespondApproval(sessionID, requestID, decision string) error {
	sess := a.lookupSession(strings.TrimSpace(sessionID))
	if sess == nil {
		return ErrSessionNotActive
	}
	ctrl, ok := sess.takePendingControl(strings.TrimSpace(requestID), false)
	if !ok {
		return ErrSessionNotActive
	}
	if decision == "accept" || decision == "acceptForSession" {
		return sess.writeControlAllow(requestID, ctrl.rawInput)
	}
	return sess.writeControlDeny(requestID, fmt.Sprintf("User declined %s", ctrl.toolName))
}

func (a *ClaudeAdapter) RespondUserInput(sessionID, requestID string, answers map[string][]string) error {
	sess := a.lookupSession(strings.TrimSpace(sessionID))
	if sess == nil {
		return ErrSessionNotActive
	}
	ctrl, ok := sess.takePendingControl(strings.TrimSpace(requestID), true)
	if !ok {
		return ErrSessionNotActive
	}
	if ctrl.elicitation {
		return sess.answerElicitation(requestID, answers)
	}
	if len(answers) == 0 {
		return sess.writeControlDeny(requestID, "User dismissed question")
	}
	updated := buildClaudeUpdatedQuestionInput(ctrl.rawInput, answers)
	return sess.writeControlAllow(requestID, updated)
}

func (a *ClaudeAdapter) CompactThread(_ context.Context, _ string) error {
	return ErrCompactNotSupported
}

func (a *ClaudeAdapter) HasThread(sessionID string) bool {
	return a.lookupClaudeSessionID(strings.TrimSpace(sessionID)) != ""
}

func (a *ClaudeAdapter) DropSession(sessionID string) {
	a.mu.Lock()
	id := strings.TrimSpace(sessionID)
	delete(a.sessionIDs, id)
	if sess := a.sessions[id]; sess != nil {
		sess.dropped = true
	}
	a.mu.Unlock()
}

func (a *ClaudeAdapter) lookupClaudeSessionID(sessionID string) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.sessionIDs[sessionID]
}

var claudeSessionPattern = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$`)
var claudeMessagePattern = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func validClaudeID(id string) bool { return claudeSessionPattern.MatchString(id) }

func claudeResumeID(p *parsedTurnRequest) string {
	ref := p.thread
	if ref != nil && ref.Fork && ref.Account != "" && claudeMessagePattern.MatchString(ref.TurnID) {
		return ref.ThreadID
	}
	return p.resumeID()
}

func (a *ClaudeAdapter) Steer(sessionID, prompt string) error {
	cleanID := strings.TrimSpace(sessionID)
	if cleanID == "" || strings.TrimSpace(prompt) == "" {
		return fmt.Errorf("%w: session id and prompt are required", ErrInvalidRequest)
	}
	sess := a.lookupSession(cleanID)
	if sess == nil {
		return ErrSessionNotActive
	}
	return sess.writeSteer(prompt)
}

func (a *ClaudeAdapter) Interrupt(sessionID string) error {
	sess := a.lookupSession(strings.TrimSpace(sessionID))
	if sess == nil {
		return ErrSessionNotActive
	}
	if err := sess.writeControlInterrupt(); err != nil {
		sess.closeStdin()
	}
	sess.closeStdin()
	sess.cancel()
	return nil
}

func (a *ClaudeAdapter) Close() error {
	a.mu.Lock()
	a.closed = true
	active := make([]*activeClaudeSession, 0, len(a.sessions))
	for _, sess := range a.sessions {
		active = append(active, sess)
	}
	clear(a.sessions)
	a.mu.Unlock()

	for _, sess := range active {
		sess.closeStdin()
		sess.cancel()
	}
	return nil
}

func (a *ClaudeAdapter) isClosed() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.closed
}

func (a *ClaudeAdapter) registerSession(sessionID string, sess *activeClaudeSession) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed {
		return ErrAdapterClosed
	}
	if a.sessions[sessionID] != nil {
		return ErrSessionNotActive
	}
	a.sessions[sessionID] = sess
	return nil
}

func (a *ClaudeAdapter) unregisterSession(sessionID string, sess *activeClaudeSession) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.sessions[sessionID] == sess {
		delete(a.sessions, sessionID)
	}
}

func (a *ClaudeAdapter) lookupSession(sessionID string) *activeClaudeSession {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.sessions[sessionID]
}

func (s *activeClaudeSession) writeSteer(prompt string, images ...PromptImage) error {
	s.stdinMu.Lock()
	defer s.stdinMu.Unlock()
	if !s.stdinOpen || s.stdin == nil {
		return ErrSteerNotSupported
	}
	raw, err := json.Marshal(claudeUserLine{
		Type: "user",
		Message: claudeUserMessage{
			Role:    "user",
			Content: claudeContent(prompt, images),
		},
	})
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	if _, err := s.stdin.Write(raw); err != nil {
		s.stdinOpen = false
		closeQuietly(s.stdin, "claude stdin")
		return ErrSteerNotSupported
	}
	return nil
}

func (s *activeClaudeSession) closeStdin() {
	s.stdinMu.Lock()
	defer s.stdinMu.Unlock()
	if !s.stdinOpen || s.stdin == nil {
		return
	}
	s.stdinOpen = false
	closeQuietly(s.stdin, "claude stdin")
}

func buildClaudeArgs(req *parsedTurnRequest, stdinStream bool, resumeID string) []string {
	args := []string{"--output-format", "stream-json", "--verbose"}
	if req.prediction != PredictionOff {
		args = append(args, "--prompt-suggestions", "true")
	}
	args = appendClaudeInputArgs(args, req.prompt, stdinStream)
	if stdinStream {
		args = append(args, "--include-partial-messages", "--permission-prompt-tool", "stdio")
	}
	if permMode := claudePermissionModeArg(req); permMode != "" {
		args = append(args, "--permission-mode", permMode)
	}
	if resumeID != "" {
		args = append(args, "--resume", resumeID)
		if req.thread != nil && req.thread.Fork {
			args = append(args, "--fork-session", "--resume-session-at", req.thread.TurnID)
		}
	}
	if req.model != "" {
		args = append(args, "--model", req.model)
	}
	if req.effort != "" {
		args = append(args, "--effort", req.effort)
	}
	hasSystemPromptArg := slices.Contains(req.extraArgs, "--append-system-prompt")
	if len(req.extraArgs) > 0 {
		args = append(args, req.extraArgs...)
	}
	if req.systemPrompt != "" && !hasSystemPromptArg {
		args = append(args, "--append-system-prompt", req.systemPrompt)
	}
	return args
}

func appendClaudeInputArgs(args []string, prompt string, stdinStream bool) []string {
	if stdinStream {
		return append(args, "--input-format", "stream-json", "-p")
	}
	return append(args, "-p", prompt)
}

func openCommandPipes(prepared *sandbox.PreparedCmd) (io.WriteCloser, io.ReadCloser, io.ReadCloser, error) {
	stdin, err := prepared.Cmd.StdinPipe()
	if err != nil {
		return nil, nil, nil, fmt.Errorf("open stdin pipe: %w", err)
	}
	stdout, err := prepared.Cmd.StdoutPipe()
	if err != nil {
		closeQuietly(stdin, "stdin")
		return nil, nil, nil, fmt.Errorf("open stdout pipe: %w", err)
	}
	stderr, err := prepared.Cmd.StderrPipe()
	if err != nil {
		closeQuietly(stdin, "stdin")
		closeQuietly(stdout, "stdout")
		return nil, nil, nil, fmt.Errorf("open stderr pipe: %w", err)
	}
	return stdin, stdout, stderr, nil
}

func drainAndWaitFailedStart(stdout, stderr io.ReadCloser, prepared *sandbox.PreparedCmd) {
	closeQuietly(stdout, "claude stdout")
	closeQuietly(stderr, "claude stderr")
	if err := prepared.Cmd.Wait(); err != nil {
		return
	}
}

func consumeClaudeStream(
	stdout io.Reader,
	parsed *parsedTurnRequest,
	state *claudeTurnState,
	sess *activeClaudeSession,
) error {
	sc := newLineScanner(stdout)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "{") {
			continue
		}
		dispatchClaudeLine(line, parsed, state, sess)
	}
	return sc.Err()
}

func dispatchClaudeLine(
	line string,
	parsed *parsedTurnRequest,
	state *claudeTurnState,
	sess *activeClaudeSession,
) {
	var rec claudeNDJSONRecord
	if err := json.Unmarshal([]byte(line), &rec); err != nil {
		return
	}
	if rec.Type == "prompt_suggestion" {
		state.observeSuggestion(parsed, rec)
		return
	}
	if state.completed && parsed.prediction != PredictionOff {
		return
	}
	state.observeIdentity(rec)
	applyClaudeRecord(rec, parsed, state, sess)
}

func applyClaudeRecord(rec claudeNDJSONRecord, parsed *parsedTurnRequest, state *claudeTurnState, sess *activeClaudeSession) {
	switch rec.Type {
	case "system":
		if rec.Model != "" {
			state.model = rec.Model
		}
	case "control_cancel_request":
		sess.ctrlMu.Lock()
		delete(sess.pendingControls, rec.RequestID)
		sess.ctrlMu.Unlock()
	case "control_request":
		handleClaudeControlRequest(rec, parsed, sess)
	case "content_block_delta":
		handleClaudeDelta(rec.Delta, parsed, state)
	case "stream_event":
		handleClaudeStreamEvent(rec.Event, parsed, state)
	case "assistant":
		handleClaudeAssistant(rec.Message, parsed, state)
	case "user":
		handleClaudeUserToolResults(rec.Message, parsed, state)
	case "result":
		handleClaudeResult(rec, parsed, state, sess)
	case "error":
		handleClaudeErrorRecord(rec, parsed, state)
	}
}

func handleClaudeStreamEvent(ev *claudeStreamEvent, parsed *parsedTurnRequest, state *claudeTurnState) {
	if ev == nil {
		return
	}
	if ev.Type == "content_block_delta" {
		handleClaudeDelta(ev.Delta, parsed, state)
	}
	if ev.Usage != nil {
		emitClaudeLiveUsage(ev.Usage, parsed, state)
	}
}

func emitClaudeLiveUsage(usage *claudeUsage, parsed *parsedTurnRequest, state *claudeTurnState) {
	if usage == nil {
		return
	}
	if usage.InputTokens > 0 {
		state.inputTokens = usage.InputTokens
	}
	if usage.OutputTokens > 0 {
		state.outputTokens = usage.OutputTokens
	}
	if usage.CacheReadInputTokens > 0 {
		state.cacheReadTokens = usage.CacheReadInputTokens
	}
	if usage.CacheCreationInputTokens > 0 {
		state.cacheWriteTokens = usage.CacheCreationInputTokens
	}
	if state.inputTokens+state.outputTokens <= 0 {
		return
	}
	ev := parsed.baseEvent(EventUsageUpdated)
	ev.Model = state.model
	ev.InputTokens = state.inputTokens
	ev.OutputTokens = state.outputTokens
	ev.CacheReadTokens = state.cacheReadTokens
	ev.CacheWriteTokens = state.cacheWriteTokens
	parsed.sink(ev)
}

func handleClaudeDelta(delta *claudeDelta, parsed *parsedTurnRequest, state *claudeTurnState) {
	if delta == nil {
		return
	}
	switch delta.Type {
	case "text_delta":
		if delta.Text == "" {
			return
		}
		clean := parsed.scrub(delta.Text)
		state.streamedText.WriteString(clean)
		state.sawTextDelta = true
		ev := parsed.baseEvent(EventTextDelta)
		ev.Text = clean
		ev.Model = state.model
		parsed.sink(ev)
	case "thinking_delta":
		if delta.Thinking == "" {
			return
		}
		ev := parsed.baseEvent(EventThinkingDelta)
		ev.Text = parsed.scrub(delta.Thinking)
		if state.separateThinking {
			ev.Text = "\n\n" + ev.Text
		}
		state.separateThinking = false
		state.sawThinkingDelta = true
		ev.Model = state.model
		parsed.sink(ev)
	}
}

func handleClaudeAssistant(msg *claudeMessage, parsed *parsedTurnRequest, state *claudeTurnState) {
	if msg == nil {
		return
	}
	if msg.Model != "" {
		state.model = msg.Model
	}
	if msg.Usage != nil {
		emitClaudeLiveUsage(msg.Usage, parsed, state)
	}
	for _, block := range msg.Content {
		handleClaudeAssistantBlock(block, parsed, state)
	}
	state.sawTextDelta = false
	state.separateThinking = state.sawThinkingDelta
	state.sawThinkingDelta = false
}

func handleClaudeAssistantBlock(block claudeContentBlock, parsed *parsedTurnRequest, state *claudeTurnState) {
	switch block.Type {
	case "text":
		if block.Text == "" {
			return
		}
		clean := parsed.scrub(block.Text)
		state.assistantText.WriteString(clean)
		if state.sawTextDelta {
			return
		}
		ev := parsed.baseEvent(EventTextDelta)
		ev.Text = clean
		ev.Model = state.model
		parsed.sink(ev)
	case "thinking":
		if block.Thinking == "" || state.sawThinkingDelta {
			return
		}
		ev := parsed.baseEvent(EventThinkingDelta)
		ev.Text = parsed.scrub(block.Thinking)
		ev.Model = state.model
		parsed.sink(ev)
	case "tool_use":
		handleClaudeToolUse(block, parsed, state)
	}
}

func handleClaudeToolUse(block claudeContentBlock, parsed *parsedTurnRequest, state *claudeTurnState) {
	switch block.Name {
	case "TodoWrite":
		handleClaudeTodoWrite(block, parsed)
	case "Task", "Agent":
		handleClaudeTaskTool(block, parsed, state)
	default:
		toolKind, command, filePath, title := classifyClaudeToolUse(block.Name, block.Input, parsed.scrub)
		diff := claudeSynthesizedDiff(block, parsed, state)
		if block.ID != "" {
			state.pendingTools[block.ID] = claudePendingTool{
				diff:     diff,
				title:    title,
				toolKind: toolKind, input: block.Input,
				command:   command,
				filePath:  filePath,
				startedAt: time.Now(),
			}
		}
		ev := parsed.baseEvent(EventToolCall)
		ev.BlockID = block.ID
		ev.Title = title
		ev.ToolKind = toolKind
		ev.ToolStatus = "running"
		ev.Command = command
		ev.FilePath = filePath
		ev.Text = parsed.scrub(string(block.Input))
		if diff != nil {
			ev.Text = diff.Text
			ev.ToolStatus = "proposed"
		}
		ev.Model = state.model
		parsed.sink(ev)
	}
}

func classifyClaudeToolUse(name string, rawInput json.RawMessage, scrub func(string) string) (string, string, string, string) {
	var params map[string]any
	if err := json.Unmarshal(rawInput, &params); err != nil {
		params = nil
	}
	cmd := scrub(claudeParamString(params, "command", "query", "pattern", "url"))
	filePath := scrub(claudeParamString(params, "file_path", "path"))
	lower := strings.ToLower(strings.TrimSpace(name))
	switch lower {
	case "read", "notebookread":
		return "read", cmd, filePath, firstNonEmpty(filepath.Base(filePath), name)
	case "glob", "ls":
		return "list", cmd, filePath, firstNonEmpty(filePath, cmd, name)
	case "grep", "search":
		return "search", cmd, filePath, firstNonEmpty(cmd, filePath, name)
	case "bash":
		return "command", cmd, filePath, firstNonEmpty(cmd, name)
	case "edit", "write", "multiedit", "notebookedit":
		return "file_change", cmd, filePath, firstNonEmpty(filepath.Base(filePath), name)
	case "websearch", "webfetch":
		return "web_search", cmd, filePath, firstNonEmpty(cmd, name)
	}
	if strings.HasPrefix(lower, "mcp__") {
		return "mcp", cmd, filePath, name
	}
	return "tool", cmd, filePath, name
}

func claudeParamString(params map[string]any, keys ...string) string {
	for _, key := range keys {
		raw, ok := params[key]
		if !ok {
			continue
		}
		val, ok := raw.(string)
		if ok && strings.TrimSpace(val) != "" {
			return strings.TrimSpace(val)
		}
	}
	return ""
}

func handleClaudeTodoWrite(block claudeContentBlock, parsed *parsedTurnRequest) {
	var input claudeTodoInput
	if err := json.Unmarshal(block.Input, &input); err != nil {
		return
	}
	steps := make([]PlanStepEvent, 0, len(input.Todos))
	objective := ""
	for idx, item := range input.Todos {
		id := firstNonEmpty(item.ID, strconv.Itoa(idx+1))
		title := parsed.scrub(firstNonEmpty(item.Content, item.ActiveForm))
		status := firstNonEmpty(item.Status, "pending")
		steps = append(steps, PlanStepEvent{
			ID:     id,
			Title:  title,
			Status: status,
		})
		if objective == "" || status == "in_progress" {
			objective = title
		}
	}
	ev := parsed.baseEvent(EventPlanUpdated)
	ev.BlockID = block.ID
	ev.Title = block.Name
	ev.PlanObjective = objective
	ev.PlanSteps = steps
	parsed.sink(ev)
}

func handleClaudeTaskTool(block claudeContentBlock, parsed *parsedTurnRequest, state *claudeTurnState) {
	var input claudeTaskInput
	if err := json.Unmarshal(block.Input, &input); err != nil {
		return
	}
	sub := SubagentEvent{
		ID:              firstNonEmpty(block.ID, "task"),
		Role:            firstNonEmpty(input.SubagentType, "subagent"),
		ToolID:          parsed.toolID,
		Model:           firstNonEmpty(input.Model, state.model),
		Status:          "running",
		Summary:         parsed.scrub(firstNonEmpty(input.Description, input.Prompt)),
		Prompt:          parsed.scrub(input.Prompt),
		StartedAtUnixMs: time.Now().UTC().UnixMilli(),
	}
	state.subagents[sub.ID] = sub
	copySub := sub
	ev := parsed.baseEvent(EventSubagentUpdated)
	ev.BlockID = sub.ID
	ev.Title = sub.Role
	ev.Subagent = &copySub
	parsed.sink(ev)
}

func handleClaudeUserToolResults(msg *claudeMessage, parsed *parsedTurnRequest, state *claudeTurnState) {
	if msg == nil {
		return
	}
	for _, block := range msg.Content {
		if block.Type != "tool_result" {
			continue
		}
		if sub, ok := state.subagents[block.ToolUseID]; ok {
			emitClaudeSubagentResult(block, sub, parsed, state)
			continue
		}
		if pending, ok := state.pendingTools[block.ToolUseID]; ok {
			emitClaudeToolCompleted(block, pending, parsed, state)
		}
	}
}

func emitClaudeSubagentResult(block claudeContentBlock, sub SubagentEvent, parsed *parsedTurnRequest, state *claudeTurnState) {
	sub.Status = "completed"
	if block.IsError {
		sub.Status = "failed"
	}
	if summary := extractClaudeToolResultSummary(block.Content); summary != "" {
		scrubbed := parsed.scrub(summary)
		sub.Summary = scrubbed
		sub.Output = scrubbed
	}
	if sub.StartedAtUnixMs > 0 {
		sub.DurationMs = max(time.Now().UTC().UnixMilli()-sub.StartedAtUnixMs, 1)
	}
	state.subagents[block.ToolUseID] = sub
	copySub := sub
	ev := parsed.baseEvent(EventSubagentUpdated)
	ev.BlockID = sub.ID
	ev.Title = sub.Role
	ev.Subagent = &copySub
	parsed.sink(ev)
}

func emitClaudeToolCompleted(block claudeContentBlock, pending claudePendingTool, parsed *parsedTurnRequest, state *claudeTurnState) {
	delete(state.pendingTools, block.ToolUseID)
	if pending.diff != nil && !block.IsError {
		pending.diff.DurationMs = max(time.Since(pending.startedAt).Milliseconds(), 1)
		parsed.sink(*pending.diff)
		return
	}
	status := "completed"
	if block.IsError {
		status = "failed"
	}
	ev := parsed.baseEvent(EventToolCompleted)
	ev.BlockID = block.ToolUseID
	ev.Title = pending.title
	ev.ToolKind = pending.toolKind
	ev.ToolStatus = status
	ev.Command = pending.command
	ev.FilePath = pending.filePath
	ev.IsError = block.IsError
	ev.DurationMs = max(time.Since(pending.startedAt).Milliseconds(), 1)
	ev.Text = parsed.scrub(extractClaudeToolResultSummary(block.Content))
	if ev.ToolKind == "mcp" {
		parsed.attachEmbeddedApp(&ev, pending.input, block.Content)
	}
	ev.Model = state.model
	parsed.sink(ev)
}

func extractClaudeToolResultSummary(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var asString string
	if err := json.Unmarshal(raw, &asString); err == nil {
		return strings.TrimSpace(asString)
	}
	var blocks []struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &blocks); err != nil {
		return ""
	}
	parts := make([]string, 0, len(blocks))
	for _, b := range blocks {
		if trimmed := strings.TrimSpace(b.Text); trimmed != "" {
			parts = append(parts, trimmed)
		}
	}
	return strings.Join(parts, "\n")
}

func handleClaudeResult(
	rec claudeNDJSONRecord,
	parsed *parsedTurnRequest,
	state *claudeTurnState,
	sess *activeClaudeSession,
) {
	applyClaudeUsage(rec, state)
	if rec.Result != "" {
		state.resultText = parsed.scrub(rec.Result)
	}
	if rec.IsError {
		msg := firstNonEmpty(state.resultText, "claude turn failed")
		state.turnErr = classifyErrorWithContext(parsed.toolID, msg, "")
		errEv := parsed.baseEvent(EventError)
		errEv.ErrMsg = msg
		parsed.sink(errEv)
	}
	res := state.buildResult()
	ev := parsed.baseEvent(EventTurnCompleted)
	ev.Text = res.Text
	ev.Model = res.Model
	ev.InputTokens = res.InputTokens
	ev.OutputTokens = res.OutputTokens
	ev.CacheReadTokens = res.CacheReadTokens
	ev.CacheWriteTokens = res.CacheWriteTokens
	ev.CostUSD = res.CostUSD
	parsed.sink(ev)
	state.completed = true
	if parsed.prediction != PredictionOff && state.turnErr == nil && sess.expirePrediction != nil {
		state.predictionTimer = time.AfterFunc(3*time.Second, sess.expirePrediction)
	}
	sess.closeStdin()
}

func applyClaudeUsage(rec claudeNDJSONRecord, state *claudeTurnState) {
	if rec.Model != "" {
		state.model = rec.Model
	}
	if rec.TotalCostUSD > 0 {
		state.costUSD = rec.TotalCostUSD
	}
	if rec.Usage != nil {
		state.inputTokens = rec.Usage.InputTokens
		state.outputTokens = rec.Usage.OutputTokens
		state.cacheReadTokens = rec.Usage.CacheReadInputTokens
		state.cacheWriteTokens = rec.Usage.CacheCreationInputTokens
	}
	for mName, mu := range rec.ModelUsage {
		if state.model == "" {
			state.model = mName
		}
		if state.costUSD == 0 && mu.CostUSD > 0 {
			state.costUSD = mu.CostUSD
		}
		if state.inputTokens == 0 && state.outputTokens == 0 {
			state.inputTokens = mu.InputTokens
			state.outputTokens = mu.OutputTokens
			state.cacheReadTokens = mu.CacheReadInputTokens
			state.cacheWriteTokens = mu.CacheCreationInputTokens
		}
	}
}

func handleClaudeErrorRecord(rec claudeNDJSONRecord, parsed *parsedTurnRequest, state *claudeTurnState) {
	rawMsg := rec.Result
	errType := ""
	if rec.Error != nil {
		errType = strings.TrimSpace(rec.Error.Type)
		if rec.Error.Message != "" {
			rawMsg = rec.Error.Message
		}
	}
	clean := parsed.scrub(firstNonEmpty(rawMsg, errType, "claude stream error"))
	state.turnErr = classifyErrorWithContext(parsed.toolID, clean, errType)
	ev := parsed.baseEvent(EventError)
	ev.ErrMsg = clean
	parsed.sink(ev)
}

func (s *claudeTurnState) buildResult() TurnResult {
	text := s.resultText
	if text == "" {
		text = s.streamedText.String()
	}
	if text == "" {
		text = s.assistantText.String()
	}
	return TurnResult{
		Text:             text,
		Model:            s.model,
		InputTokens:      s.inputTokens,
		OutputTokens:     s.outputTokens,
		CacheReadTokens:  s.cacheReadTokens,
		CacheWriteTokens: s.cacheWriteTokens,
		CostUSD:          s.costUSD,
		Tier:             TierStructured,
	}
}

func finalizeClaudeTurn(
	parsed *parsedTurnRequest,
	state *claudeTurnState,
	stderrRing *cappedRing,
	scanErr, waitErr, ctxErr error,
) (TurnResult, error) {
	res := state.buildResult()
	if state.turnErr != nil {
		return res, enrichClaudeTurnError(parsed.toolID, state.turnErr, stderrRing)
	}
	if ctxErr != nil {
		ev := parsed.baseEvent(EventError)
		ev.ErrMsg = parsed.scrub(ctxErr.Error())
		parsed.sink(ev)
		return res, ctxErr
	}
	if scanErr != nil {
		ev := parsed.baseEvent(EventError)
		ev.ErrMsg = parsed.scrub(scanErr.Error())
		parsed.sink(ev)
		return res, fmt.Errorf("read claude stream: %w", scanErr)
	}
	if waitErr != nil {
		msg := buildProcessExitMessage("claude", waitErr, stderrRing)
		cleanMsg := parsed.scrub(msg)
		ev := parsed.baseEvent(EventError)
		ev.ErrMsg = cleanMsg
		parsed.sink(ev)
		if rl := ClassifyRateLimitText(parsed.toolID, cleanMsg); rl != nil {
			return res, rl
		}
		return res, fmt.Errorf("%s: %w", msg, waitErr)
	}
	if !state.completed {
		ev := parsed.baseEvent(EventTurnCompleted)
		ev.Text = res.Text
		ev.Model = res.Model
		ev.InputTokens = res.InputTokens
		ev.OutputTokens = res.OutputTokens
		ev.CacheReadTokens = res.CacheReadTokens
		ev.CacheWriteTokens = res.CacheWriteTokens
		ev.CostUSD = res.CostUSD
		parsed.sink(ev)
	}
	return res, nil
}

func buildProcessExitMessage(name string, waitErr error, stderrRing *cappedRing) string {
	stderrText := stderrRing.text()
	if stderrText != "" {
		return fmt.Sprintf("%s exited: %s", name, stderrText)
	}
	return fmt.Sprintf("%s exited: %s", name, waitErr.Error())
}

func enrichClaudeTurnError(toolID string, turnErr error, stderrRing *cappedRing) error {
	if _, ok := IsRateLimitError(turnErr); ok {
		return turnErr
	}
	stderrText := stderrRing.text()
	if stderrText == "" {
		return turnErr
	}
	if rl := ClassifyRateLimitText(toolID, turnErr.Error()+"\n"+stderrText); rl != nil {
		rl.RawMessage = turnErr.Error()
		return rl
	}
	return turnErr
}

func (state *claudeTurnState) observeIdentity(rec claudeNDJSONRecord) {
	if rec.Type == "assistant" && rec.ParentToolUseID == "" && claudeMessagePattern.MatchString(rec.UUID) {
		state.resultID = rec.UUID
	}
	if rec.SessionID != "" && (rec.Type == "result" || rec.Type == "system" && rec.Subtype == "init") {
		if state.claudeSessionID != "" && state.claudeSessionID != rec.SessionID {
			state.turnErr = ErrSessionNotActive
		}
		state.claudeSessionID = rec.SessionID
	}
}
