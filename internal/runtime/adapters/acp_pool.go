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
	maxPausedEvents    = 256
	acpInitTimeout     = 15 * time.Second
	acpDefaultIdleTTL  = 5 * time.Minute
	acpProtocolVersion = 1
)

type ACPPool struct {
	driver  sandbox.Driver
	idleTTL time.Duration

	mu       sync.Mutex
	closed   bool
	toolArgs map[string][]string
	workers  map[acpPoolKey]*acpWorker
	starting map[acpPoolKey]*acpWorkerSlot
	active   map[string]*acpActiveSession
}

type acpPoolKey struct {
	toolID  string
	workDir string
}

type acpWorkerSlot struct {
	ready  chan struct{}
	worker *acpWorker
	err    error
}

type acpPendingCall struct {
	replyCh     chan rpcReply
	promptQueue *boundedQueue[acpQueuedItem]
}

type acpQueuedItem struct {
	env          jsonRPCEnvelope
	isPromptDone bool
	promptReply  rpcReply
}

type acpWorker struct {
	key      acpPoolKey
	prepared *sandbox.PreparedCmd
	cancel   context.CancelFunc
	stdin    io.WriteCloser
	writeMu  sync.Mutex
	seq      atomic.Int64

	scrubMu   sync.RWMutex
	scrubbers map[string]func(string) string
	stderr    *cappedRing

	pendingMu sync.Mutex
	pending   map[string]*acpPendingCall

	routeMu    sync.RWMutex
	solirToACP map[string]string
	routes     map[string]*acpActiveSession

	activeTurns atomic.Int32
	lastUsed    atomic.Int64
	broken      atomic.Bool
	retireOnce  sync.Once
	stderrDone  chan struct{}
	doneCh      chan struct{}
	onRetire    func(*acpWorker)
}

type acpActiveSession struct {
	solirSessionID string
	acpSessionID   string
	worker         *acpWorker
	queue          *boundedQueue[acpQueuedItem]

	mu       sync.Mutex
	requests map[string]json.RawMessage
}

type acpTurnState struct {
	model            string
	text             strings.Builder
	inputTokens      int64
	outputTokens     int64
	cacheReadTokens  int64
	cacheWriteTokens int64
	costUSD          float64
}

type acpInitParams struct {
	ProtocolVersion    int               `json:"protocolVersion"`
	ClientCapabilities acpClientCaps     `json:"clientCapabilities"`
	ClientInfo         acpClientInfoSpec `json:"clientInfo"`
}

type acpClientCaps struct {
	FS       acpFSCaps `json:"fs"`
	Terminal bool      `json:"terminal"`
}

type acpFSCaps struct {
	ReadTextFile  bool `json:"readTextFile"`
	WriteTextFile bool `json:"writeTextFile"`
}

type acpClientInfoSpec struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

type acpSessionNewParams struct {
	Cwd        string   `json:"cwd,omitempty"`
	MCPServers []string `json:"mcpServers"`
	Model      string   `json:"model,omitempty"`
}

type acpSessionNewResult struct {
	SessionID string `json:"sessionId"`
}

type acpPromptPart struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type acpSessionPromptParams struct {
	SessionID string          `json:"sessionId"`
	Prompt    []acpPromptPart `json:"prompt"`
}

type acpSessionCancelParams struct {
	SessionID string `json:"sessionId"`
}

type acpSessionHeader struct {
	SessionID string `json:"sessionId"`
}

type acpSessionUpdateParams struct {
	SessionID string            `json:"sessionId"`
	Update    *acpSessionUpdate `json:"update"`
}

type acpSessionUpdate struct {
	SessionUpdate string          `json:"sessionUpdate"`
	Text          string          `json:"text"`
	Content       *acpContentBody `json:"content"`
	ToolCallID    string          `json:"toolCallId"`
	Title         string          `json:"title"`
	Kind          string          `json:"kind"`
	Status        string          `json:"status"`
	Diff          string          `json:"diff"`
	Entries       []acpPlanEntry  `json:"entries"`
	Usage         *acpUsageBody   `json:"usage"`
}

type acpContentBody struct {
	Type string `json:"type"`
	Text string `json:"text"`
	Diff string `json:"diff"`
}

type acpPlanEntry struct {
	ID       string `json:"id"`
	Content  string `json:"content"`
	Priority string `json:"priority"`
	Status   string `json:"status"`
}

type acpUsageBody struct {
	InputTokens      int64   `json:"inputTokens"`
	OutputTokens     int64   `json:"outputTokens"`
	CacheReadTokens  int64   `json:"cacheReadTokens"`
	CacheWriteTokens int64   `json:"cacheWriteTokens"`
	CostUSD          float64 `json:"costUsd"`
}

type acpPermissionParams struct {
	SessionID string           `json:"sessionId"`
	RequestID string           `json:"requestId"`
	ToolCall  *acpPermToolCall `json:"toolCall"`
	Options   []acpPermOption  `json:"options"`
	Scope     string           `json:"impactScope"`
}

type acpPermToolCall struct {
	ToolCallID string   `json:"toolCallId"`
	Title      string   `json:"title"`
	Kind       string   `json:"kind"`
	Locations  []string `json:"locations"`
}

type acpPermOption struct {
	OptionID string `json:"optionId"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
}

type acpElicitationParams struct {
	SessionID     string `json:"sessionId"`
	ElicitationID string `json:"elicitationId"`
	Message       string `json:"message"`
	Mode          string `json:"mode"`
}

type acpPromptResult struct {
	StopReason string        `json:"stopReason"`
	Text       string        `json:"text"`
	Model      string        `json:"model"`
	Usage      *acpUsageBody `json:"usage"`
}

func NewACPPool(driver sandbox.Driver) *ACPPool {
	return &ACPPool{
		driver:  driver,
		idleTTL: acpDefaultIdleTTL,
		toolArgs: map[string][]string{
			"gemini":   {"--experimental-acp"},
			"opencode": {"acp"},
			"pi":       {"acp"},
		},
		workers:  make(map[acpPoolKey]*acpWorker),
		starting: make(map[acpPoolKey]*acpWorkerSlot),
		active:   make(map[string]*acpActiveSession),
	}
}

func (p *ACPPool) Name() string {
	return "acp_pool"
}

func (p *ACPPool) RegisterTool(toolID string, args []string) {
	id := normalizeToolID(toolID)
	if id == "" {
		return
	}
	p.mu.Lock()
	p.toolArgs[id] = append([]string(nil), args...)
	p.mu.Unlock()
}

func (p *ACPPool) SupportsTool(toolID string) bool {
	id := normalizeToolID(toolID)
	if id == "" {
		return false
	}
	p.mu.Lock()
	_, ok := p.toolArgs[id]
	p.mu.Unlock()
	return ok
}

func (p *ACPPool) Capabilities(_ string) AdapterCapabilities {
	return AdapterCapabilities{
		Streaming:           true,
		Thinking:            true,
		ToolStreaming:       true,
		InlineDiffs:         true,
		InteractiveApproval: true,
		UserInput:           true,
		PlanMode:            true,
		NativeThreadResume:  true,
		MidTurnSteer:        false,
		Interrupt:           true,
		NativeCompact:       false,
		NativeMCP:           true,
		MultimodalInput:     true,
	}
}

func (p *ACPPool) RunTurn(ctx context.Context, req TurnRequest, sink EventSink) (TurnResult, error) {
	if p.driver == nil {
		return TurnResult{}, ErrMissingDriver
	}
	parsed, err := parseTurnRequest(req, sink)
	if err != nil {
		return TurnResult{}, err
	}
	worker, err := p.acquireWorker(ctx, &parsed)
	if err != nil {
		return TurnResult{}, err
	}
	defer worker.releaseTurn()

	worker.registerScrubber(parsed.sessionID, parsed.scrub)
	defer worker.unregisterScrubber(parsed.sessionID)

	acpSessionID, err := worker.ensureSession(ctx, &parsed)
	if err != nil {
		return TurnResult{}, err
	}

	sess := &acpActiveSession{
		solirSessionID: parsed.sessionID,
		acpSessionID:   acpSessionID,
		worker:         worker,
		queue:          newBoundedQueue[acpQueuedItem](maxPausedEvents),
		requests:       make(map[string]json.RawMessage),
	}
	if err := p.registerActiveSession(worker, sess); err != nil {
		return TurnResult{}, err
	}
	defer p.unregisterActiveSession(worker, sess)

	return p.driveACPTurn(ctx, worker, sess, &parsed)
}

func (p *ACPPool) driveACPTurn(
	ctx context.Context,
	worker *acpWorker,
	sess *acpActiveSession,
	parsed *parsedTurnRequest,
) (TurnResult, error) {
	startEv := parsed.baseEvent(EventTurnStarted)
	startEv.Model = parsed.model
	parsed.sink(startEv)

	promptParams := acpSessionPromptParams{
		SessionID: sess.acpSessionID,
		Prompt:    []acpPromptPart{{Type: "text", Text: parsed.prompt}},
	}
	idKey, err := worker.startPromptCall(promptParams, sess.queue)
	if err != nil {
		ev := parsed.baseEvent(EventError)
		ev.ErrMsg = parsed.scrub(err.Error())
		parsed.sink(ev)
		return TurnResult{Tier: TierStructured}, fmt.Errorf("acp session/prompt: %w", err)
	}
	defer worker.deletePending(idKey)

	state := &acpTurnState{model: parsed.model}
	return consumeACPQueue(ctx, worker, sess, parsed, state)
}

func consumeACPQueue(
	ctx context.Context,
	worker *acpWorker,
	sess *acpActiveSession,
	parsed *parsedTurnRequest,
	state *acpTurnState,
) (TurnResult, error) {
	for {
		item, ok, err := sess.queue.pop(ctx)
		if err != nil {
			if ctx.Err() != nil {
				sendBestEffortACPCancel(worker, sess.acpSessionID)
			}
			ev := parsed.baseEvent(EventError)
			ev.ErrMsg = parsed.scrub(err.Error())
			parsed.sink(ev)
			return state.buildResult(), err
		}
		if !ok {
			return state.buildResult(), nil
		}
		if item.isPromptDone {
			return handleACPPromptDone(item.promptReply, parsed, state)
		}
		handleACPEnvelope(item.env, sess, parsed, state)
	}
}

func sendBestEffortACPCancel(worker *acpWorker, acpSessionID string) {
	if err := worker.notify("session/cancel", acpSessionCancelParams{SessionID: acpSessionID}); err != nil {
		return
	}
}

func (p *ACPPool) Steer(sessionID, prompt string) error {
	cleanID := strings.TrimSpace(sessionID)
	if cleanID == "" || strings.TrimSpace(prompt) == "" {
		return fmt.Errorf("%w: session id and prompt are required", ErrInvalidRequest)
	}
	if p.lookupActiveSession(cleanID) == nil {
		return ErrSessionNotActive
	}
	return ErrSteerNotSupported
}

func (p *ACPPool) Interrupt(sessionID string) error {
	sess := p.lookupActiveSession(strings.TrimSpace(sessionID))
	if sess == nil {
		return ErrSessionNotActive
	}
	return sess.worker.notify("session/cancel", acpSessionCancelParams{
		SessionID: sess.acpSessionID,
	})
}

func (p *ACPPool) RespondApproval(sessionID, requestID, decision string) error {
	outcome := "rejected"
	if decision == "accept" || decision == "acceptForSession" {
		outcome = "approved"
	}
	return p.RespondPermission(sessionID, requestID, outcome)
}

func (p *ACPPool) RespondUserInput(sessionID, requestID string, answers map[string][]string) error {
	if len(answers) == 0 {
		return p.RespondElicitation(sessionID, requestID, "decline", nil)
	}
	content := make(map[string]any, len(answers))
	for k, vals := range answers {
		if len(vals) == 1 {
			content[k] = vals[0]
			continue
		}
		content[k] = vals
	}
	return p.RespondElicitation(sessionID, requestID, "accept", content)
}

func (p *ACPPool) CompactThread(_ context.Context, _ string) error {
	return ErrCompactNotSupported
}

func (p *ACPPool) HasThread(sessionID string) bool {
	cleanID := strings.TrimSpace(sessionID)
	if cleanID == "" {
		return false
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, w := range p.workers {
		w.routeMu.RLock()
		_, ok := w.solirToACP[cleanID]
		w.routeMu.RUnlock()
		if ok {
			return true
		}
	}
	return false
}

func (p *ACPPool) DropSession(sessionID string) {
	cleanID := strings.TrimSpace(sessionID)
	if cleanID == "" {
		return
	}
	p.mu.Lock()
	workers := make([]*acpWorker, 0, len(p.workers))
	for _, w := range p.workers {
		workers = append(workers, w)
	}
	p.mu.Unlock()
	for _, w := range workers {
		w.routeMu.Lock()
		acpID, ok := w.solirToACP[cleanID]
		if ok {
			delete(w.solirToACP, cleanID)
			delete(w.routes, acpID)
		}
		w.routeMu.Unlock()
	}
}

func (p *ACPPool) RespondPermission(sessionID, requestID, outcome string) error {
	sess := p.lookupActiveSession(strings.TrimSpace(sessionID))
	if sess == nil {
		return ErrSessionNotActive
	}
	rpcID, ok := sess.popRequestRPCID(strings.TrimSpace(requestID))
	if !ok {
		return fmt.Errorf("%w: permission request %s not pending", ErrInvalidRequest, requestID)
	}
	return writeJSONLine(sess.worker.stdin, &sess.worker.writeMu, jsonRPCResponse{
		JSONRPC: "2.0",
		ID:      rpcID,
		Result: map[string]any{
			"outcome": map[string]string{"outcome": outcome},
		},
	})
}

func (p *ACPPool) RespondElicitation(sessionID, requestID, action string, content map[string]any) error {
	sess := p.lookupActiveSession(strings.TrimSpace(sessionID))
	if sess == nil {
		return ErrSessionNotActive
	}
	rpcID, ok := sess.popRequestRPCID(strings.TrimSpace(requestID))
	if !ok {
		return fmt.Errorf("%w: elicitation request %s not pending", ErrInvalidRequest, requestID)
	}
	return writeJSONLine(sess.worker.stdin, &sess.worker.writeMu, jsonRPCResponse{
		JSONRPC: "2.0",
		ID:      rpcID,
		Result: map[string]any{
			"action":  action,
			"content": content,
		},
	})
}

func (p *ACPPool) RetireIdle(maxIdle time.Duration) int {
	if maxIdle < 0 {
		maxIdle = p.idleTTL
	}
	now := time.Now()
	p.mu.Lock()
	var victims []*acpWorker
	for key, w := range p.workers {
		if w.shouldRetireIdle(now, maxIdle) {
			delete(p.workers, key)
			victims = append(victims, w)
		}
	}
	p.mu.Unlock()

	for _, w := range victims {
		w.retire(errors.New("acp worker retired idle"))
	}
	return len(victims)
}

func (p *ACPPool) StderrLines(toolID, workDir string) []string {
	key := acpPoolKey{toolID: normalizeToolID(toolID), workDir: strings.TrimSpace(workDir)}
	p.mu.Lock()
	w := p.workers[key]
	p.mu.Unlock()
	if w == nil {
		return nil
	}
	return w.stderr.snapshotLines()
}

func (p *ACPPool) Close() error {
	p.mu.Lock()
	p.closed = true
	workers := make([]*acpWorker, 0, len(p.workers))
	for _, w := range p.workers {
		workers = append(workers, w)
	}
	clear(p.workers)
	clear(p.active)
	p.mu.Unlock()

	for _, w := range workers {
		w.retire(ErrAdapterClosed)
	}
	return nil
}

func (p *ACPPool) acquireWorker(ctx context.Context, parsed *parsedTurnRequest) (*acpWorker, error) {
	key := acpPoolKey{toolID: parsed.toolID, workDir: parsed.workDir}
	for {
		w, slot, dead, err := p.tryGrabOrStartSlot(key)
		if dead != nil {
			dead.retire(errors.New("acp broken worker replaced"))
		}
		if err != nil {
			return nil, err
		}
		if w != nil {
			return w, nil
		}
		if slot != nil {
			if err := awaitWorkerSlot(ctx, slot); err != nil {
				return nil, err
			}
			continue
		}
		return p.finishSpawningSlot(ctx, key, parsed)
	}
}

func (p *ACPPool) tryGrabOrStartSlot(key acpPoolKey) (*acpWorker, *acpWorkerSlot, *acpWorker, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return nil, nil, nil, ErrAdapterClosed
	}
	var dead *acpWorker
	if existing := p.workers[key]; existing != nil {
		if !existing.broken.Load() {
			existing.activeTurns.Add(1)
			return existing, nil, nil, nil
		}
		delete(p.workers, key)
		dead = existing
	}
	if inflight := p.starting[key]; inflight != nil {
		return nil, inflight, dead, nil
	}
	p.starting[key] = &acpWorkerSlot{ready: make(chan struct{})}
	return nil, nil, dead, nil
}

func awaitWorkerSlot(ctx context.Context, slot *acpWorkerSlot) error {
	select {
	case <-slot.ready:
		return slot.err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (p *ACPPool) finishSpawningSlot(
	ctx context.Context,
	key acpPoolKey,
	parsed *parsedTurnRequest,
) (*acpWorker, error) {
	w, err := p.spawnACPWorker(ctx, key, parsed)

	p.mu.Lock()
	slot := p.starting[key]
	delete(p.starting, key)
	if err == nil && p.closed {
		err = ErrAdapterClosed
	}
	if err == nil {
		w.activeTurns.Add(1)
		p.workers[key] = w
	}
	if slot != nil {
		slot.worker = w
		slot.err = err
		close(slot.ready)
	}
	p.mu.Unlock()

	if err != nil {
		if w != nil {
			w.retire(err)
		}
		return nil, err
	}
	return w, nil
}

func (p *ACPPool) lookupToolArgs(toolID string) []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	args, ok := p.toolArgs[toolID]
	if !ok {
		return []string{"acp"}
	}
	return append([]string(nil), args...)
}

func (p *ACPPool) spawnACPWorker(
	ctx context.Context,
	key acpPoolKey,
	parsed *parsedTurnRequest,
) (*acpWorker, error) {
	workerCtx, workerCancel := context.WithCancel(context.Background())
	args := p.lookupToolArgs(key.toolID)
	prepared, err := p.driver.Prepare(workerCtx, parsed.execSpec(args))
	if err != nil {
		workerCancel()
		return nil, fmt.Errorf("prepare acp worker %s: %w", key.toolID, err)
	}
	stdin, stdout, stderr, err := openCommandPipes(prepared)
	if err != nil {
		workerCancel()
		runCleanup(prepared)
		return nil, err
	}
	if err := prepared.Cmd.Start(); err != nil {
		closeQuietly(stdin, "acp stdin")
		closeQuietly(stdout, "acp stdout")
		closeQuietly(stderr, "acp stderr")
		workerCancel()
		runCleanup(prepared)
		return nil, fmt.Errorf("start acp worker %s: %w", key.toolID, err)
	}

	w := &acpWorker{
		key:        key,
		prepared:   prepared,
		cancel:     workerCancel,
		stdin:      stdin,
		scrubbers:  map[string]func(string) string{parsed.sessionID: parsed.scrub},
		stderr:     newCappedRing(defaultStderrCap),
		pending:    make(map[string]*acpPendingCall),
		solirToACP: make(map[string]string),
		routes:     make(map[string]*acpActiveSession),
		stderrDone: make(chan struct{}),
		doneCh:     make(chan struct{}),
		onRetire:   p.detachWorker,
	}
	w.lastUsed.Store(time.Now().UnixNano())
	go func() {
		defer close(w.stderrDone)
		drainStderr(stderr, w.combinedScrubber, w.stderr)
	}()
	go w.readLoop(stdout)

	if err := w.initialize(ctx); err != nil {
		w.retire(err)
		return nil, err
	}
	return w, nil
}

func (p *ACPPool) detachWorker(w *acpWorker) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.workers[w.key] == w {
		delete(p.workers, w.key)
	}
}

func (p *ACPPool) registerActiveSession(w *acpWorker, sess *acpActiveSession) error {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return ErrAdapterClosed
	}
	p.active[sess.solirSessionID] = sess
	p.mu.Unlock()

	w.routeMu.Lock()
	w.routes[sess.acpSessionID] = sess
	w.routeMu.Unlock()
	return nil
}

func (p *ACPPool) unregisterActiveSession(w *acpWorker, sess *acpActiveSession) {
	p.mu.Lock()
	if p.active[sess.solirSessionID] == sess {
		delete(p.active, sess.solirSessionID)
	}
	p.mu.Unlock()

	w.routeMu.Lock()
	if w.routes[sess.acpSessionID] == sess {
		delete(w.routes, sess.acpSessionID)
	}
	w.routeMu.Unlock()
}

func (p *ACPPool) lookupActiveSession(sessionID string) *acpActiveSession {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.active[sessionID]
}

func (w *acpWorker) initialize(ctx context.Context) error {
	initCtx, cancel := context.WithTimeout(ctx, acpInitTimeout)
	defer cancel()
	_, err := w.call(initCtx, "initialize", acpInitParams{
		ProtocolVersion: acpProtocolVersion,
		ClientCapabilities: acpClientCaps{
			FS:       acpFSCaps{ReadTextFile: false, WriteTextFile: false},
			Terminal: false,
		},
		ClientInfo: acpClientInfoSpec{Name: "solir", Version: "1.0.0"},
	})
	if err != nil {
		return fmt.Errorf("acp initialize: %w", err)
	}
	return nil
}

func (w *acpWorker) ensureSession(ctx context.Context, parsed *parsedTurnRequest) (string, error) {
	w.routeMu.RLock()
	existing := w.solirToACP[parsed.sessionID]
	w.routeMu.RUnlock()
	if existing != "" {
		return existing, nil
	}
	raw, err := w.call(ctx, "session/new", acpSessionNewParams{
		Cwd:        parsed.workDir,
		MCPServers: []string{},
		Model:      parsed.model,
	})
	if err != nil {
		return "", fmt.Errorf("acp session/new: %w", err)
	}
	var res acpSessionNewResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return "", fmt.Errorf("decode acp session/new: %w", err)
	}
	acpID := strings.TrimSpace(res.SessionID)
	if acpID == "" {
		return "", errors.New("acp session/new returned empty sessionId")
	}
	w.routeMu.Lock()
	w.solirToACP[parsed.sessionID] = acpID
	w.routeMu.Unlock()
	return acpID, nil
}

func (w *acpWorker) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	if w.broken.Load() {
		return nil, errors.New("acp worker is closed")
	}
	id := w.seq.Add(1)
	idKey := strconv.FormatInt(id, 10)
	replyCh := make(chan rpcReply, 1)

	w.pendingMu.Lock()
	if len(w.pending) >= maxPendingRPCCalls {
		w.pendingMu.Unlock()
		return nil, ErrRPCOverload
	}
	w.pending[idKey] = &acpPendingCall{replyCh: replyCh}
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
		return nil, buildWorkerExitError("acp worker", nil, nil, w.stderr)
	case <-ctx.Done():
		w.deletePending(idKey)
		return nil, ctx.Err()
	}
}

func (w *acpWorker) startPromptCall(
	params acpSessionPromptParams,
	queue *boundedQueue[acpQueuedItem],
) (string, error) {
	if w.broken.Load() {
		return "", errors.New("acp worker is closed")
	}
	id := w.seq.Add(1)
	idKey := strconv.FormatInt(id, 10)

	w.pendingMu.Lock()
	if len(w.pending) >= maxPendingRPCCalls {
		w.pendingMu.Unlock()
		return "", ErrRPCOverload
	}
	w.pending[idKey] = &acpPendingCall{promptQueue: queue}
	w.pendingMu.Unlock()

	err := writeJSONLine(w.stdin, &w.writeMu, jsonRPCRequest{
		JSONRPC: "2.0",
		ID:      id,
		Method:  "session/prompt",
		Params:  params,
	})
	if err != nil {
		w.deletePending(idKey)
		return "", err
	}
	return idKey, nil
}

func (w *acpWorker) notify(method string, params any) error {
	if w.broken.Load() {
		return errors.New("acp worker is closed")
	}
	return writeJSONLine(w.stdin, &w.writeMu, jsonRPCNotification{
		JSONRPC: "2.0",
		Method:  method,
		Params:  params,
	})
}

func (w *acpWorker) deletePending(idKey string) {
	w.pendingMu.Lock()
	delete(w.pending, idKey)
	w.pendingMu.Unlock()
}

func (w *acpWorker) readLoop(stdout io.ReadCloser) {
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

	exitErr := buildWorkerExitError("acp worker "+w.key.toolID, scanErr, waitErr, w.stderr)
	w.failAll(exitErr)
	w.triggerShutdown()
	close(w.doneCh)
}

func (w *acpWorker) dispatchLine(line string) {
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
	w.routeSessionEvent(env)
}

func (w *acpWorker) resolvePending(idKey string, env jsonRPCEnvelope) {
	w.pendingMu.Lock()
	call, ok := w.pending[idKey]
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
	if call.promptQueue != nil {
		call.promptQueue.push(acpQueuedItem{isPromptDone: true, promptReply: rep}, true)
		return
	}
	call.replyCh <- rep
}

func (w *acpWorker) routeSessionEvent(env jsonRPCEnvelope) {
	acpSessionID := extractACPSessionID(env.Params)
	if acpSessionID == "" {
		return
	}
	w.routeMu.RLock()
	sess := w.routes[acpSessionID]
	w.routeMu.RUnlock()
	if sess == nil {
		return
	}
	priority := isACPPriorityMethod(env.Method)
	sess.queue.push(acpQueuedItem{env: env}, priority)
}

func (w *acpWorker) failAll(err error) {
	w.broken.Store(true)
	w.pendingMu.Lock()
	for key, call := range w.pending {
		delete(w.pending, key)
		deliverPendingFailure(call, err)
	}
	w.pendingMu.Unlock()

	w.routeMu.RLock()
	for _, sess := range w.routes {
		sess.queue.closeWithErr(err)
	}
	w.routeMu.RUnlock()
}

func deliverPendingFailure(call *acpPendingCall, err error) {
	if call.promptQueue != nil {
		call.promptQueue.closeWithErr(err)
		return
	}
	call.replyCh <- rpcReply{err: err}
}

func (w *acpWorker) triggerShutdown() {
	w.retireOnce.Do(func() {
		w.broken.Store(true)
		closeQuietly(w.stdin, "acp stdin")
		w.cancel()
		if w.onRetire != nil {
			w.onRetire(w)
		}
	})
}

func (w *acpWorker) retire(reason error) {
	w.triggerShutdown()
	<-w.doneCh
	w.failAll(reason)
}

func (w *acpWorker) releaseTurn() {
	w.lastUsed.Store(time.Now().UnixNano())
	w.activeTurns.Add(-1)
}

func (w *acpWorker) shouldRetireIdle(now time.Time, maxIdle time.Duration) bool {
	if w.broken.Load() {
		return true
	}
	if w.activeTurns.Load() > 0 {
		return false
	}
	if maxIdle == 0 {
		return true
	}
	last := time.Unix(0, w.lastUsed.Load())
	return now.Sub(last) >= maxIdle
}

func (w *acpWorker) registerScrubber(sessionID string, fn func(string) string) {
	w.scrubMu.Lock()
	w.scrubbers[sessionID] = fn
	w.scrubMu.Unlock()
}

func (w *acpWorker) unregisterScrubber(sessionID string) {
	w.scrubMu.Lock()
	if len(w.scrubbers) > 1 {
		delete(w.scrubbers, sessionID)
	}
	w.scrubMu.Unlock()
}

func (w *acpWorker) combinedScrubber() func(string) string {
	w.scrubMu.RLock()
	fns := make([]func(string) string, 0, len(w.scrubbers))
	for _, fn := range w.scrubbers {
		if fn != nil {
			fns = append(fns, fn)
		}
	}
	w.scrubMu.RUnlock()
	return func(s string) string {
		out := s
		for _, fn := range fns {
			out = fn(out)
		}
		return out
	}
}

func (s *acpActiveSession) recordRequestRPCID(requestID string, rpcID json.RawMessage) {
	if requestID == "" || len(rpcID) == 0 {
		return
	}
	s.mu.Lock()
	s.requests[requestID] = append(json.RawMessage(nil), rpcID...)
	s.mu.Unlock()
}

func (s *acpActiveSession) popRequestRPCID(requestID string) (json.RawMessage, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rpcID, ok := s.requests[requestID]
	if ok {
		delete(s.requests, requestID)
	}
	return rpcID, ok
}

func isACPPriorityMethod(method string) bool {
	return method == "session/request_permission" || method == "elicitation/create"
}

func extractACPSessionID(raw json.RawMessage) string {
	var hdr acpSessionHeader
	if err := json.Unmarshal(raw, &hdr); err != nil {
		return ""
	}
	return strings.TrimSpace(hdr.SessionID)
}

func handleACPEnvelope(
	env jsonRPCEnvelope,
	sess *acpActiveSession,
	parsed *parsedTurnRequest,
	state *acpTurnState,
) {
	switch env.Method {
	case "session/update":
		handleACPSessionUpdate(env.Params, parsed, state)
	case "session/request_permission":
		handleACPPermissionRequest(env, sess, parsed)
	case "elicitation/create":
		handleACPElicitationRequest(env, sess, parsed)
	}
}

func handleACPSessionUpdate(raw json.RawMessage, parsed *parsedTurnRequest, state *acpTurnState) {
	var p acpSessionUpdateParams
	if err := json.Unmarshal(raw, &p); err != nil || p.Update == nil {
		return
	}
	u := p.Update
	switch u.SessionUpdate {
	case "agent_message_chunk":
		handleACPMessageChunk(u, parsed, state)
	case "agent_thought_chunk":
		handleACPThoughtChunk(u, parsed, state)
	case "tool_call", "tool_call_update":
		handleACPToolUpdate(u, parsed)
	case "plan":
		handleACPPlanUpdate(u, parsed)
	case "usage_update":
		applyACPUsage(u.Usage, state)
	}
}

func handleACPMessageChunk(u *acpSessionUpdate, parsed *parsedTurnRequest, state *acpTurnState) {
	chunk := extractACPUpdateText(u)
	if chunk == "" {
		return
	}
	clean := parsed.scrub(chunk)
	state.text.WriteString(clean)
	ev := parsed.baseEvent(EventTextDelta)
	ev.Text = clean
	ev.Model = state.model
	parsed.sink(ev)
}

func handleACPThoughtChunk(u *acpSessionUpdate, parsed *parsedTurnRequest, state *acpTurnState) {
	chunk := extractACPUpdateText(u)
	if chunk == "" {
		return
	}
	ev := parsed.baseEvent(EventThinkingDelta)
	ev.Text = parsed.scrub(chunk)
	ev.Model = state.model
	parsed.sink(ev)
}

func handleACPToolUpdate(u *acpSessionUpdate, parsed *parsedTurnRequest) {
	diffText := u.Diff
	if diffText == "" && u.Content != nil {
		diffText = u.Content.Diff
	}
	if diffText != "" {
		ev := parsed.baseEvent(EventDiff)
		ev.BlockID = u.ToolCallID
		ev.Title = firstNonEmpty(u.Title, u.Kind, "diff")
		ev.Text = parsed.scrub(diffText)
		parsed.sink(ev)
		return
	}
	ev := parsed.baseEvent(EventToolCall)
	ev.BlockID = u.ToolCallID
	ev.Title = firstNonEmpty(u.Title, u.Kind, "tool_call")
	ev.Text = parsed.scrub(firstNonEmpty(extractACPUpdateText(u), u.Status))
	parsed.sink(ev)
}

func handleACPPlanUpdate(u *acpSessionUpdate, parsed *parsedTurnRequest) {
	steps := make([]PlanStepEvent, 0, len(u.Entries))
	objective := ""
	for idx, entry := range u.Entries {
		title := parsed.scrub(entry.Content)
		status := firstNonEmpty(entry.Status, "pending")
		steps = append(steps, PlanStepEvent{
			ID:     firstNonEmpty(entry.ID, strconv.Itoa(idx+1)),
			Title:  title,
			Status: status,
		})
		if objective == "" || status == "in_progress" {
			objective = title
		}
	}
	ev := parsed.baseEvent(EventPlanUpdated)
	ev.PlanObjective = objective
	ev.PlanSteps = steps
	parsed.sink(ev)
}

func handleACPPermissionRequest(env jsonRPCEnvelope, sess *acpActiveSession, parsed *parsedTurnRequest) {
	var p acpPermissionParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		return
	}
	toolCallID, title, kind, scope := extractACPPermFields(p)
	reqID := firstNonEmpty(p.RequestID, toolCallID, normalizeRPCID(env.ID))
	sess.recordRequestRPCID(reqID, env.ID)

	ev := parsed.baseEvent(EventApprovalNeeded)
	ev.BlockID = reqID
	ev.Approval = &ApprovalPrompt{
		RequestID:   reqID,
		Kind:        firstNonEmpty(kind, "permission"),
		Target:      parsed.scrub(title),
		ImpactScope: parsed.scrub(scope),
	}
	parsed.sink(ev)
}

func extractACPPermFields(p acpPermissionParams) (string, string, string, string) {
	if p.ToolCall == nil {
		return "", "", "permission", p.Scope
	}
	scope := firstNonEmpty(p.Scope, strings.Join(p.ToolCall.Locations, ", "))
	return p.ToolCall.ToolCallID, p.ToolCall.Title, p.ToolCall.Kind, scope
}

func handleACPElicitationRequest(env jsonRPCEnvelope, sess *acpActiveSession, parsed *parsedTurnRequest) {
	var p acpElicitationParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		return
	}
	reqID := firstNonEmpty(p.ElicitationID, normalizeRPCID(env.ID))
	sess.recordRequestRPCID(reqID, env.ID)

	ev := parsed.baseEvent(EventApprovalNeeded)
	ev.BlockID = reqID
	ev.Approval = &ApprovalPrompt{
		RequestID:   reqID,
		Kind:        "elicitation",
		Target:      parsed.scrub(p.Message),
		ImpactScope: firstNonEmpty(p.Mode, "user_input"),
	}
	parsed.sink(ev)
}

func handleACPPromptDone(
	rep rpcReply,
	parsed *parsedTurnRequest,
	state *acpTurnState,
) (TurnResult, error) {
	if rep.err != nil {
		clean := parsed.scrub(rep.err.Error())
		ev := parsed.baseEvent(EventError)
		ev.ErrMsg = clean
		parsed.sink(ev)
		return state.buildResult(), rep.err
	}
	applyACPPromptResult(rep.result, parsed, state)
	finalRes := state.buildResult()
	ev := parsed.baseEvent(EventTurnCompleted)
	ev.Text = finalRes.Text
	ev.Model = finalRes.Model
	ev.InputTokens = finalRes.InputTokens
	ev.OutputTokens = finalRes.OutputTokens
	ev.CacheReadTokens = finalRes.CacheReadTokens
	ev.CacheWriteTokens = finalRes.CacheWriteTokens
	ev.CostUSD = finalRes.CostUSD
	parsed.sink(ev)
	return finalRes, nil
}

func applyACPPromptResult(raw json.RawMessage, parsed *parsedTurnRequest, state *acpTurnState) {
	if len(raw) == 0 {
		return
	}
	var res acpPromptResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return
	}
	if res.Model != "" {
		state.model = res.Model
	}
	if state.text.Len() == 0 && res.Text != "" {
		state.text.WriteString(parsed.scrub(res.Text))
	}
	applyACPUsage(res.Usage, state)
}

func extractACPUpdateText(u *acpSessionUpdate) string {
	if u.Content != nil && u.Content.Text != "" {
		return u.Content.Text
	}
	return u.Text
}

func applyACPUsage(usage *acpUsageBody, state *acpTurnState) {
	if usage == nil {
		return
	}
	if usage.InputTokens > 0 {
		state.inputTokens = usage.InputTokens
	}
	if usage.OutputTokens > 0 {
		state.outputTokens = usage.OutputTokens
	}
	if usage.CacheReadTokens > 0 {
		state.cacheReadTokens = usage.CacheReadTokens
	}
	if usage.CacheWriteTokens > 0 {
		state.cacheWriteTokens = usage.CacheWriteTokens
	}
	if usage.CostUSD > 0 {
		state.costUSD = usage.CostUSD
	}
}

func (s *acpTurnState) buildResult() TurnResult {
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
