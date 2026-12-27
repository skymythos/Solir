package adapters

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"
	"sync"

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

func drainAndWaitFailedStart(stdout, stderr io.ReadCloser, prepared *sandbox.PreparedCmd) {
	closeQuietly(stdout, "claude stdout")
	closeQuietly(stderr, "claude stderr")
	if err := prepared.Cmd.Wait(); err != nil {
		return
	}
}
