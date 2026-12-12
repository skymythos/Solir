package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	maxCodexQueuedEvents = 256
	codexInitTimeout     = 15 * time.Second
	codexControlTimeout  = 10 * time.Second
	codexCancelTimeout   = 2 * time.Second
)

type CodexAppServerAdapter struct {
	driver sandbox.Driver

	mu      sync.Mutex
	closed  bool
	workers map[codexWorkerKey]*codexWorker
	active  map[string]*codexActiveTurn
}

type codexWorkerKey struct {
	binaryPath string
	workDir    string
}

type codexWorker struct {
	key      codexWorkerKey
	prepared *sandbox.PreparedCmd
	cancel   context.CancelFunc
	stdin    io.WriteCloser
	writeMu  sync.Mutex
	seq      atomic.Int64

	scrubMu sync.RWMutex
	scrubFn func(string) string
	stderr  *cappedRing

	pendingMu sync.Mutex
	pending   map[string]chan rpcReply

	stateMu sync.Mutex
	threads map[string]string
	turns   map[string]*codexActiveTurn

	broken     atomic.Bool
	stderrDone chan struct{}
	doneCh     chan struct{}
	onExit     func(*codexWorker)
}

type codexActiveTurn struct {
	sessionID string
	threadID  string
	worker    *codexWorker
	queue     *boundedQueue[jsonRPCEnvelope]

	mu        sync.Mutex
	turnID    string
	approvals map[string]json.RawMessage
}

type codexTurnState struct {
	model            string
	text             strings.Builder
	inputTokens      int64
	outputTokens     int64
	cacheReadTokens  int64
	cacheWriteTokens int64
	costUSD          float64
}

type codexInitializeParams struct {
	ClientInfo codexClientInfo `json:"clientInfo"`
}

type codexClientInfo struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

type codexThreadStartParams struct {
	Cwd                   string `json:"cwd,omitempty"`
	Model                 string `json:"model,omitempty"`
	DeveloperInstructions string `json:"developerInstructions,omitempty"`
}

type codexThreadStartResult struct {
	ThreadID string `json:"threadId"`
	Thread   *struct {
		ID string `json:"id"`
	} `json:"thread"`
}

type codexInputItem struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type codexTurnStartParams struct {
	ThreadID string           `json:"threadId"`
	Input    []codexInputItem `json:"input"`
	Model    string           `json:"model,omitempty"`
	Effort   string           `json:"effort,omitempty"`
}

type codexTurnStartResult struct {
	TurnID string `json:"turnId"`
	Turn   *struct {
		ID string `json:"id"`
	} `json:"turn"`
}

type codexTurnSteerParams struct {
	ThreadID       string           `json:"threadId"`
	ExpectedTurnID string           `json:"expectedTurnId,omitempty"`
	Input          []codexInputItem `json:"input"`
}

type codexTurnInterruptParams struct {
	ThreadID string `json:"threadId"`
	TurnID   string `json:"turnId,omitempty"`
}

type codexNotificationHeader struct {
	ThreadID string `json:"threadId"`
	TurnID   string `json:"turnId"`
	Turn     *struct {
		ID       string `json:"id"`
		ThreadID string `json:"threadId"`
	} `json:"turn"`
}

type codexDeltaParams struct {
	ItemID  string `json:"itemId"`
	Delta   string `json:"delta"`
	Text    string `json:"text"`
	Summary string `json:"summary"`
}

type codexPlanParams struct {
	ItemID    string          `json:"itemId"`
	Delta     string          `json:"delta"`
	Objective string          `json:"objective"`
	Steps     []codexPlanStep `json:"steps"`
	Plan      []codexPlanStep `json:"plan"`
}

type codexPlanStep struct {
	ID     string `json:"id"`
	Step   string `json:"step"`
	Title  string `json:"title"`
	Status string `json:"status"`
}

type codexDiffParams struct {
	ItemID string `json:"itemId"`
	Diff   string `json:"diff"`
	Title  string `json:"title"`
}

type codexTokenUsageParams struct {
	InputTokens       int64                `json:"inputTokens"`
	OutputTokens      int64                `json:"outputTokens"`
	CachedInputTokens int64                `json:"cachedInputTokens"`
	CacheWriteTokens  int64                `json:"cacheWriteTokens"`
	CostUSD           float64              `json:"costUsd"`
	TokenUsage        *codexTokenUsageBox  `json:"tokenUsage"`
	Usage             *codexTokenBreakdown `json:"usage"`
}

type codexTokenUsageBox struct {
	Total *codexTokenBreakdown `json:"total"`
	Last  *codexTokenBreakdown `json:"last"`
}

type codexTokenBreakdown struct {
	InputTokens       int64   `json:"inputTokens"`
	OutputTokens      int64   `json:"outputTokens"`
	CachedInputTokens int64   `json:"cachedInputTokens"`
	CacheWriteTokens  int64   `json:"cacheWriteTokens"`
	CostUSD           float64 `json:"costUsd"`
}

type codexApprovalParams struct {
	RequestID   string   `json:"requestId"`
	ItemID      string   `json:"itemId"`
	CallID      string   `json:"callId"`
	Kind        string   `json:"kind"`
	Command     string   `json:"command"`
	ParsedCmd   []string `json:"parsedCmd"`
	Target      string   `json:"target"`
	Cwd         string   `json:"cwd"`
	Reason      string   `json:"reason"`
	ImpactScope string   `json:"impactScope"`
}

type codexItemParams struct {
	Item *struct {
		ID      string `json:"id"`
		Type    string `json:"type"`
		Command string `json:"command"`
		Tool    string `json:"tool"`
		Status  string `json:"status"`
	} `json:"item"`
}

type codexTurnCompletedParams struct {
	Status string `json:"status"`
	Text   string `json:"text"`
	Error  *struct {
		Message string `json:"message"`
	} `json:"error"`
	Turn *struct {
		Status string `json:"status"`
		Error  *struct {
			Message string `json:"message"`
		} `json:"error"`
	} `json:"turn"`
}

func NewCodexAppServerAdapter(driver sandbox.Driver) *CodexAppServerAdapter {
	return &CodexAppServerAdapter{
		driver:  driver,
		workers: make(map[codexWorkerKey]*codexWorker),
		active:  make(map[string]*codexActiveTurn),
	}
}

func (a *CodexAppServerAdapter) Name() string {
	return "codex_appserver"
}

func (a *CodexAppServerAdapter) SupportsTool(toolID string) bool {
	return normalizeToolID(toolID) == "codex"
}

func (a *CodexAppServerAdapter) RunTurn(ctx context.Context, req TurnRequest, sink EventSink) (TurnResult, error) {
	if a.driver == nil {
		return TurnResult{}, ErrMissingDriver
	}
	parsed, err := parseTurnRequest(req, sink)
	if err != nil {
		return TurnResult{}, err
	}
	worker, err := a.acquireWorker(ctx, &parsed)
	if err != nil {
		return TurnResult{}, err
	}
	worker.setScrub(parsed.scrub)

	threadID, err := worker.ensureThread(ctx, &parsed)
	if err != nil {
		return TurnResult{}, err
	}

	turn := &codexActiveTurn{
		sessionID: parsed.sessionID,
		threadID:  threadID,
		worker:    worker,
		queue:     newBoundedQueue[jsonRPCEnvelope](maxCodexQueuedEvents),
		approvals: make(map[string]json.RawMessage),
	}
	if err := a.registerActiveTurn(worker, turn); err != nil {
		return TurnResult{}, err
	}
	defer a.unregisterActiveTurn(worker, turn)

	return a.driveCodexTurn(ctx, worker, turn, &parsed)
}

func (a *CodexAppServerAdapter) driveCodexTurn(
	ctx context.Context,
	worker *codexWorker,
	turn *codexActiveTurn,
	parsed *parsedTurnRequest,
) (TurnResult, error) {
	startParams := codexTurnStartParams{
		ThreadID: turn.threadID,
		Input:    []codexInputItem{{Type: "text", Text: parsed.prompt}},
		Model:    parsed.model,
		Effort:   parsed.effort,
	}
	rawResp, err := worker.call(ctx, "turn/start", startParams)
	if err != nil {
		ev := parsed.baseEvent(EventError)
		ev.ErrMsg = parsed.scrub(err.Error())
		parsed.sink(ev)
		return TurnResult{Tier: TierStructured}, fmt.Errorf("codex turn/start: %w", err)
	}
	turn.setTurnID(parseCodexTurnID(rawResp))

	startEv := parsed.baseEvent(EventTurnStarted)
	startEv.Model = parsed.model
	parsed.sink(startEv)

	state := &codexTurnState{model: parsed.model}
	return consumeCodexTurnQueue(ctx, worker, turn, parsed, state)
}

func consumeCodexTurnQueue(
	ctx context.Context,
	worker *codexWorker,
	turn *codexActiveTurn,
	parsed *parsedTurnRequest,
	state *codexTurnState,
) (TurnResult, error) {
	for {
		env, ok, err := turn.queue.pop(ctx)
		if err != nil {
			if ctx.Err() != nil {
				sendBestEffortCodexInterrupt(worker, turn)
			}
			ev := parsed.baseEvent(EventError)
			ev.ErrMsg = parsed.scrub(err.Error())
			parsed.sink(ev)
			return state.buildResult(), err
		}
		if !ok {
			return state.buildResult(), nil
		}
		done, turnErr := handleCodexEnvelope(env, turn, parsed, state)
		if done {
			return state.buildResult(), turnErr
		}
	}
}

func sendBestEffortCodexInterrupt(worker *codexWorker, turn *codexActiveTurn) {
	cancelCtx, cancel := context.WithTimeout(context.Background(), codexCancelTimeout)
	defer cancel()
	_, err := worker.call(cancelCtx, "turn/interrupt", codexTurnInterruptParams{
		ThreadID: turn.threadID,
		TurnID:   turn.getTurnID(),
	})
	if err != nil {
		return
	}
}

func (a *CodexAppServerAdapter) Steer(sessionID, prompt string) error {
	cleanID := strings.TrimSpace(sessionID)
	if cleanID == "" || strings.TrimSpace(prompt) == "" {
		return fmt.Errorf("%w: session id and prompt are required", ErrInvalidRequest)
	}
	turn := a.lookupActiveTurn(cleanID)
	if turn == nil {
		return ErrSessionNotActive
	}
	ctx, cancel := context.WithTimeout(context.Background(), codexControlTimeout)
	defer cancel()
	_, err := turn.worker.call(ctx, "turn/steer", codexTurnSteerParams{
		ThreadID:       turn.threadID,
		ExpectedTurnID: turn.getTurnID(),
		Input:          []codexInputItem{{Type: "text", Text: prompt}},
	})
	return err
}

func (a *CodexAppServerAdapter) Interrupt(sessionID string) error {
	turn := a.lookupActiveTurn(strings.TrimSpace(sessionID))
	if turn == nil {
		return ErrSessionNotActive
	}
	ctx, cancel := context.WithTimeout(context.Background(), codexControlTimeout)
	defer cancel()
	_, err := turn.worker.call(ctx, "turn/interrupt", codexTurnInterruptParams{
		ThreadID: turn.threadID,
		TurnID:   turn.getTurnID(),
	})
	return err
}

func (a *CodexAppServerAdapter) RespondApproval(sessionID, requestID, decision string) error {
	turn := a.lookupActiveTurn(strings.TrimSpace(sessionID))
	if turn == nil {
		return ErrSessionNotActive
	}
	rpcID, ok := turn.popApprovalRPCID(strings.TrimSpace(requestID))
	if !ok {
		return fmt.Errorf("%w: approval request %s not pending", ErrInvalidRequest, requestID)
	}
	return writeJSONLine(turn.worker.stdin, &turn.worker.writeMu, jsonRPCResponse{
		JSONRPC: "2.0",
		ID:      rpcID,
		Result:  map[string]string{"decision": decision},
	})
}

func (a *CodexAppServerAdapter) Close() error {
	a.mu.Lock()
	a.closed = true
	workers := make([]*codexWorker, 0, len(a.workers))
	for _, w := range a.workers {
		workers = append(workers, w)
	}
	clear(a.workers)
	clear(a.active)
	a.mu.Unlock()

	for _, w := range workers {
		w.shutdown(ErrAdapterClosed)
	}
	return nil
}

func (a *CodexAppServerAdapter) acquireWorker(ctx context.Context, parsed *parsedTurnRequest) (*codexWorker, error) {
	key := codexWorkerKey{binaryPath: parsed.binaryPath, workDir: parsed.workDir}
	a.mu.Lock()
	if a.closed {
		a.mu.Unlock()
		return nil, ErrAdapterClosed
	}
	existing := a.workers[key]
	if existing != nil && !existing.broken.Load() {
		a.mu.Unlock()
		return existing, nil
	}
	if existing != nil {
		delete(a.workers, key)
	}
	a.mu.Unlock()

	if existing != nil {
		existing.shutdown(errors.New("codex worker replaced"))
	}
	fresh, err := a.spawnCodexWorker(ctx, key, parsed)
	if err != nil {
		return nil, err
	}

	a.mu.Lock()
	if a.closed {
		a.mu.Unlock()
		fresh.shutdown(ErrAdapterClosed)
		return nil, ErrAdapterClosed
	}
	if current := a.workers[key]; current != nil && !current.broken.Load() {
		a.mu.Unlock()
		fresh.shutdown(errors.New("codex worker deduplicated"))
		return current, nil
	}
	a.workers[key] = fresh
	a.mu.Unlock()
	return fresh, nil
}

func (a *CodexAppServerAdapter) spawnCodexWorker(
	ctx context.Context,
	key codexWorkerKey,
	parsed *parsedTurnRequest,
) (*codexWorker, error) {
	workerCtx, workerCancel := context.WithCancel(context.Background())
	spec := parsed.execSpec([]string{"app-server", "--listen", "stdio://"})
	prepared, err := a.driver.Prepare(workerCtx, spec)
	if err != nil {
		workerCancel()
		return nil, fmt.Errorf("prepare codex app-server: %w", err)
	}
	stdin, stdout, stderr, err := openCommandPipes(prepared)
	if err != nil {
		workerCancel()
		runCleanup(prepared)
		return nil, err
	}
	if err := prepared.Cmd.Start(); err != nil {
		closeQuietly(stdin, "codex stdin")
		closeQuietly(stdout, "codex stdout")
		closeQuietly(stderr, "codex stderr")
		workerCancel()
		runCleanup(prepared)
		return nil, fmt.Errorf("start codex app-server: %w", err)
	}

	w := &codexWorker{
		key:        key,
		prepared:   prepared,
		cancel:     workerCancel,
		stdin:      stdin,
		scrubFn:    parsed.scrub,
		stderr:     newCappedRing(defaultStderrCap),
		pending:    make(map[string]chan rpcReply),
		threads:    make(map[string]string),
		turns:      make(map[string]*codexActiveTurn),
		stderrDone: make(chan struct{}),
		doneCh:     make(chan struct{}),
		onExit:     a.detachWorker,
	}
	go func() {
		defer close(w.stderrDone)
		drainStderr(stderr, w.getScrub, w.stderr)
	}()
	go w.readLoop(stdout)

	if err := w.initialize(ctx); err != nil {
		w.shutdown(err)
		return nil, err
	}
	return w, nil
}

func (a *CodexAppServerAdapter) detachWorker(w *codexWorker) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.workers[w.key] == w {
		delete(a.workers, w.key)
	}
}

func (a *CodexAppServerAdapter) registerActiveTurn(w *codexWorker, turn *codexActiveTurn) error {
	a.mu.Lock()
	if a.closed {
		a.mu.Unlock()
		return ErrAdapterClosed
	}
	a.active[turn.sessionID] = turn
	a.mu.Unlock()

	w.stateMu.Lock()
	w.turns[turn.threadID] = turn
	w.stateMu.Unlock()
	return nil
}

func (a *CodexAppServerAdapter) unregisterActiveTurn(w *codexWorker, turn *codexActiveTurn) {
	a.mu.Lock()
	if a.active[turn.sessionID] == turn {
		delete(a.active, turn.sessionID)
	}
	a.mu.Unlock()

	w.stateMu.Lock()
	if w.turns[turn.threadID] == turn {
		delete(w.turns, turn.threadID)
	}
	w.stateMu.Unlock()
}

func (a *CodexAppServerAdapter) lookupActiveTurn(sessionID string) *codexActiveTurn {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.active[sessionID]
}

func (w *codexWorker) initialize(ctx context.Context) error {
	initCtx, cancel := context.WithTimeout(ctx, codexInitTimeout)
	defer cancel()
	_, err := w.call(initCtx, "initialize", codexInitializeParams{
		ClientInfo: codexClientInfo{Name: "solir", Version: "1.0.0"},
	})
	if err != nil {
		return fmt.Errorf("codex initialize: %w", err)
	}
	if err := w.notify("initialized", struct{}{}); err != nil {
		return fmt.Errorf("codex initialized notification: %w", err)
	}
	return nil
}

func (w *codexWorker) ensureThread(ctx context.Context, parsed *parsedTurnRequest) (string, error) {
	w.stateMu.Lock()
	cached := w.threads[parsed.sessionID]
	w.stateMu.Unlock()
	if cached != "" {
		return cached, nil
	}

	raw, err := w.call(ctx, "thread/start", codexThreadStartParams{
		Cwd:                   parsed.workDir,
		Model:                 parsed.model,
		DeveloperInstructions: parsed.systemPrompt,
	})
	if err != nil {
		return "", fmt.Errorf("codex thread/start: %w", err)
	}
	threadID := parseCodexThreadID(raw)
	if threadID == "" {
		return "", errors.New("codex thread/start returned empty thread id")
	}
	w.stateMu.Lock()
	w.threads[parsed.sessionID] = threadID
	w.stateMu.Unlock()
	return threadID, nil
}

func (w *codexWorker) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	if w.broken.Load() {
		return nil, errors.New("codex worker is closed")
	}
	id := w.seq.Add(1)
	idKey := strconv.FormatInt(id, 10)
	replyCh := make(chan rpcReply, 1)

	w.pendingMu.Lock()
	if len(w.pending) >= maxPendingRPCCalls {
		w.pendingMu.Unlock()
		return nil, ErrRPCOverload
	}
	w.pending[idKey] = replyCh
	w.pendingMu.Unlock()

	err := writeJSONLine(w.stdin, &w.writeMu, jsonRPCRequest{
		JSONRPC: "2.0",
		ID:      id,
		Method:  method,
		Params:  params,
	})
	if err != nil {
		w.deletePending(idKey)
		return nil, err
	}

	select {
	case rep := <-replyCh:
		return rep.result, rep.err
	case <-w.doneCh:
		w.deletePending(idKey)
		return nil, errors.New("codex worker exited before response")
	case <-ctx.Done():
		w.deletePending(idKey)
		return nil, ctx.Err()
	}
}

func (w *codexWorker) notify(method string, params any) error {
	if w.broken.Load() {
		return errors.New("codex worker is closed")
	}
	return writeJSONLine(w.stdin, &w.writeMu, jsonRPCNotification{
		JSONRPC: "2.0",
		Method:  method,
		Params:  params,
	})
}

func (w *codexWorker) deletePending(idKey string) {
	w.pendingMu.Lock()
	delete(w.pending, idKey)
	w.pendingMu.Unlock()
}

func (w *codexWorker) readLoop(stdout io.ReadCloser) {
	sc := newLineScanner(stdout)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "{") {
			continue
		}
		w.dispatchLine(line)
	}
	scanErr := sc.Err()
	<-w.stderrDone
	waitErr := w.prepared.Cmd.Wait()
	runCleanup(w.prepared)

	exitErr := buildWorkerExitError("codex app-server", scanErr, waitErr, w.stderr)
	w.failAll(exitErr)
	if w.onExit != nil {
		w.onExit(w)
	}
	close(w.doneCh)
}

func (w *codexWorker) dispatchLine(line string) {
	var env jsonRPCEnvelope
	if err := json.Unmarshal([]byte(line), &env); err != nil {
		return
	}
	idKey := normalizeRPCID(env.ID)
	if idKey != "" && env.Method == "" {
		w.resolvePending(idKey, env)
		return
	}
	if env.Method == "" {
		return
	}
	w.routeServerEvent(env)
}

func (w *codexWorker) resolvePending(idKey string, env jsonRPCEnvelope) {
	w.pendingMu.Lock()
	ch, ok := w.pending[idKey]
	if ok {
		delete(w.pending, idKey)
	}
	w.pendingMu.Unlock()
	if !ok {
		return
	}
	rep := rpcReply{result: env.Result}
	if env.Error != nil {
		rep.err = env.Error
	}
	ch <- rep
}

func (w *codexWorker) routeServerEvent(env jsonRPCEnvelope) {
	threadID := extractCodexThreadID(env.Params)
	turn := w.lookupTurnForThread(threadID)
	if turn == nil {
		return
	}
	terminal := isCodexPriorityMethod(env.Method)
	turn.queue.push(env, terminal)
}

func (w *codexWorker) lookupTurnForThread(threadID string) *codexActiveTurn {
	w.stateMu.Lock()
	defer w.stateMu.Unlock()
	if threadID != "" {
		return w.turns[threadID]
	}
	if len(w.turns) != 1 {
		return nil
	}
	for _, turn := range w.turns {
		return turn
	}
	return nil
}

func (w *codexWorker) failAll(err error) {
	w.broken.Store(true)
	w.pendingMu.Lock()
	for key, ch := range w.pending {
		delete(w.pending, key)
		ch <- rpcReply{err: err}
	}
	w.pendingMu.Unlock()

	w.stateMu.Lock()
	for _, turn := range w.turns {
		turn.queue.closeWithErr(err)
	}
	w.stateMu.Unlock()
}

func (w *codexWorker) shutdown(reason error) {
	w.broken.Store(true)
	closeQuietly(w.stdin, "codex stdin")
	w.cancel()
	<-w.doneCh
	w.failAll(reason)
}

func (w *codexWorker) setScrub(fn func(string) string) {
	w.scrubMu.Lock()
	w.scrubFn = fn
	w.scrubMu.Unlock()
}

func (w *codexWorker) getScrub() func(string) string {
	w.scrubMu.RLock()
	fn := w.scrubFn
	w.scrubMu.RUnlock()
	if fn == nil {
		return identityScrub
	}
	return fn
}

func (t *codexActiveTurn) setTurnID(id string) {
	t.mu.Lock()
	t.turnID = id
	t.mu.Unlock()
}

func (t *codexActiveTurn) getTurnID() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.turnID
}

func (t *codexActiveTurn) recordApprovalRPCID(requestID string, rpcID json.RawMessage) {
	if requestID == "" || len(rpcID) == 0 {
		return
	}
	t.mu.Lock()
	t.approvals[requestID] = append(json.RawMessage(nil), rpcID...)
	t.mu.Unlock()
}

func (t *codexActiveTurn) popApprovalRPCID(requestID string) (json.RawMessage, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	id, ok := t.approvals[requestID]
	if ok {
		delete(t.approvals, requestID)
	}
	return id, ok
}

func isCodexPriorityMethod(method string) bool {
	switch method {
	case "turn/completed", "item/commandExecution/requestApproval", "item/fileChange/requestApproval":
		return true
	default:
		return false
	}
}

func handleCodexEnvelope(
	env jsonRPCEnvelope,
	turn *codexActiveTurn,
	parsed *parsedTurnRequest,
	state *codexTurnState,
) (bool, error) {
	switch env.Method {
	case "item/agentMessage/delta":
		handleCodexMessageDelta(env.Params, parsed, state)
	case "item/reasoning/delta":
		handleCodexReasoningDelta(env.Params, parsed, state)
	case "item/plan/delta":
		handleCodexPlanDelta(env.Params, parsed)
	case "turn/diff/updated":
		handleCodexDiffUpdated(env.Params, parsed)
	case "thread/tokenUsage/updated":
		handleCodexTokenUsage(env.Params, state)
	case "item/commandExecution/requestApproval", "item/fileChange/requestApproval":
		handleCodexApprovalRequest(env, turn, parsed)
	case "item/started", "item/completed":
		handleCodexItemEvent(env.Params, parsed)
	case "turn/completed":
		return true, handleCodexTurnCompleted(env.Params, parsed, state)
	}
	return false, nil
}

func handleCodexMessageDelta(raw json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexDeltaParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	chunk := firstNonEmpty(p.Delta, p.Text)
	if chunk == "" {
		return
	}
	clean := parsed.scrub(chunk)
	state.text.WriteString(clean)
	ev := parsed.baseEvent(EventTextDelta)
	ev.BlockID = p.ItemID
	ev.Text = clean
	ev.Model = state.model
	parsed.sink(ev)
}

func handleCodexReasoningDelta(raw json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexDeltaParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	chunk := firstNonEmpty(p.Delta, p.Summary, p.Text)
	if chunk == "" {
		return
	}
	ev := parsed.baseEvent(EventThinkingDelta)
	ev.BlockID = p.ItemID
	ev.Text = parsed.scrub(chunk)
	ev.Model = state.model
	parsed.sink(ev)
}

func handleCodexPlanDelta(raw json.RawMessage, parsed *parsedTurnRequest) {
	var p codexPlanParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	rawSteps := p.Steps
	if len(rawSteps) == 0 {
		rawSteps = p.Plan
	}
	steps := make([]PlanStepEvent, 0, len(rawSteps))
	for idx, st := range rawSteps {
		steps = append(steps, PlanStepEvent{
			ID:     firstNonEmpty(st.ID, strconv.Itoa(idx+1)),
			Title:  parsed.scrub(firstNonEmpty(st.Title, st.Step)),
			Status: firstNonEmpty(st.Status, "pending"),
		})
	}
	cleanDelta := parsed.scrub(p.Delta)
	ev := parsed.baseEvent(EventPlanUpdated)
	ev.BlockID = p.ItemID
	ev.Text = cleanDelta
	ev.PlanObjective = parsed.scrub(firstNonEmpty(p.Objective, cleanDelta))
	ev.PlanSteps = steps
	parsed.sink(ev)
}

func handleCodexDiffUpdated(raw json.RawMessage, parsed *parsedTurnRequest) {
	var p codexDiffParams
	if err := json.Unmarshal(raw, &p); err != nil || p.Diff == "" {
		return
	}
	ev := parsed.baseEvent(EventDiff)
	ev.BlockID = p.ItemID
	ev.Title = firstNonEmpty(p.Title, "turn_diff")
	ev.Text = parsed.scrub(p.Diff)
	parsed.sink(ev)
}

func handleCodexTokenUsage(raw json.RawMessage, state *codexTurnState) {
	var p codexTokenUsageParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	if p.TokenUsage != nil && p.TokenUsage.Total != nil {
		applyCodexBreakdown(p.TokenUsage.Total, state)
		return
	}
	if p.TokenUsage != nil && p.TokenUsage.Last != nil {
		applyCodexBreakdown(p.TokenUsage.Last, state)
		return
	}
	if p.Usage != nil {
		applyCodexBreakdown(p.Usage, state)
		return
	}
	applyCodexBreakdown(&codexTokenBreakdown{
		InputTokens:       p.InputTokens,
		OutputTokens:      p.OutputTokens,
		CachedInputTokens: p.CachedInputTokens,
		CacheWriteTokens:  p.CacheWriteTokens,
		CostUSD:           p.CostUSD,
	}, state)
}

func applyCodexBreakdown(b *codexTokenBreakdown, state *codexTurnState) {
	if b.InputTokens > 0 {
		state.inputTokens = b.InputTokens
	}
	if b.OutputTokens > 0 {
		state.outputTokens = b.OutputTokens
	}
	if b.CachedInputTokens > 0 {
		state.cacheReadTokens = b.CachedInputTokens
	}
	if b.CacheWriteTokens > 0 {
		state.cacheWriteTokens = b.CacheWriteTokens
	}
	if b.CostUSD > 0 {
		state.costUSD = b.CostUSD
	}
}

func handleCodexApprovalRequest(env jsonRPCEnvelope, turn *codexActiveTurn, parsed *parsedTurnRequest) {
	var p codexApprovalParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		return
	}
	reqID := firstNonEmpty(p.RequestID, p.ItemID, p.CallID, normalizeRPCID(env.ID))
	turn.recordApprovalRPCID(reqID, env.ID)

	kind := firstNonEmpty(p.Kind, defaultCodexApprovalKind(env.Method))
	target := firstNonEmpty(p.Command, strings.Join(p.ParsedCmd, " "), p.Target)
	scope := firstNonEmpty(p.ImpactScope, p.Cwd, p.Reason)

	ev := parsed.baseEvent(EventApprovalNeeded)
	ev.BlockID = reqID
	ev.Approval = &ApprovalPrompt{
		RequestID:   reqID,
		Kind:        kind,
		Target:      parsed.scrub(target),
		ImpactScope: parsed.scrub(scope),
	}
	parsed.sink(ev)
}

func defaultCodexApprovalKind(method string) string {
	if method == "item/fileChange/requestApproval" {
		return "file_change"
	}
	return "command_execution"
}

func handleCodexItemEvent(raw json.RawMessage, parsed *parsedTurnRequest) {
	var p codexItemParams
	if err := json.Unmarshal(raw, &p); err != nil || p.Item == nil {
		return
	}
	switch p.Item.Type {
	case "commandExecution", "mcpToolCall", "fileChange":
		ev := parsed.baseEvent(EventToolCall)
		ev.BlockID = p.Item.ID
		ev.Title = firstNonEmpty(p.Item.Tool, p.Item.Type)
		ev.Text = parsed.scrub(firstNonEmpty(p.Item.Command, p.Item.Status))
		parsed.sink(ev)
	}
}

func handleCodexTurnCompleted(
	raw json.RawMessage,
	parsed *parsedTurnRequest,
	state *codexTurnState,
) error {
	var p codexTurnCompletedParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil
	}
	if state.text.Len() == 0 && p.Text != "" {
		state.text.WriteString(parsed.scrub(p.Text))
	}
	status, errMsg := extractCodexCompletionStatus(p)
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

	if status == "failed" || errMsg != "" {
		cleanErr := parsed.scrub(firstNonEmpty(errMsg, "codex turn failed"))
		errEv := parsed.baseEvent(EventError)
		errEv.ErrMsg = cleanErr
		parsed.sink(errEv)
		return errors.New(cleanErr)
	}
	return nil
}

func extractCodexCompletionStatus(p codexTurnCompletedParams) (string, string) {
	status := strings.ToLower(strings.TrimSpace(p.Status))
	errMsg := ""
	if p.Error != nil {
		errMsg = p.Error.Message
	}
	if p.Turn == nil {
		return status, errMsg
	}
	if status == "" {
		status = strings.ToLower(strings.TrimSpace(p.Turn.Status))
	}
	if errMsg == "" && p.Turn.Error != nil {
		errMsg = p.Turn.Error.Message
	}
	return status, errMsg
}

func (s *codexTurnState) buildResult() TurnResult {
	return TurnResult{
		Text:             s.text.String(),
		Model:            s.model,
		InputTokens:      s.inputTokens,
		OutputTokens:     s.outputTokens,
		CacheReadTokens:  s.cacheReadTokens,
		CacheWriteTokens: s.cacheWriteTokens,
		CostUSD:          s.costUSD,
		Tier:             TierStructured,
	}
}

func parseCodexThreadID(raw json.RawMessage) string {
	var res codexThreadStartResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return ""
	}
	if res.Thread != nil && res.Thread.ID != "" {
		return res.Thread.ID
	}
	return strings.TrimSpace(res.ThreadID)
}

func parseCodexTurnID(raw json.RawMessage) string {
	var res codexTurnStartResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return ""
	}
	if res.Turn != nil && res.Turn.ID != "" {
		return res.Turn.ID
	}
	return strings.TrimSpace(res.TurnID)
}

func extractCodexThreadID(raw json.RawMessage) string {
	var hdr codexNotificationHeader
	if err := json.Unmarshal(raw, &hdr); err != nil {
		return ""
	}
	if hdr.ThreadID != "" {
		return hdr.ThreadID
	}
	if hdr.Turn != nil {
		return hdr.Turn.ThreadID
	}
	return ""
}

func buildWorkerExitError(name string, scanErr, waitErr error, stderrRing *cappedRing) error {
	stderrText := stderrRing.text()
	if stderrText != "" {
		return fmt.Errorf("%s terminated: %s", name, stderrText)
	}
	if scanErr != nil {
		return fmt.Errorf("%s stream error: %w", name, scanErr)
	}
	if waitErr != nil {
		return fmt.Errorf("%s exited: %w", name, waitErr)
	}
	return fmt.Errorf("%s closed stdout", name)
}
