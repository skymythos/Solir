package adapters

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"slices"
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
	acpConfigTimeout   = 5 * time.Second
	acpDefaultIdleTTL  = 5 * time.Minute
	acpProtocolVersion = 1
)

type ACPPool struct {
	EmbeddedApps

	driver  sandbox.Driver
	idleTTL time.Duration

	mu       sync.Mutex
	closed   bool
	workers  map[acpPoolKey]*acpWorker
	starting map[acpPoolKey]*acpWorkerSlot
	active   map[string]*acpActiveSession
}

type acpPoolKey struct {
	toolID       string
	workDir      string
	isolationKey string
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

type acpPendingRequest struct {
	elicitation bool
	rpcID       json.RawMessage
	options     []acpPermOption
}

type acpWorker struct {
	key      acpPoolKey
	prepared *sandbox.PreparedCmd
	cancel   context.CancelFunc
	stdin    io.WriteCloser
	writeMu  sync.Mutex
	seq      atomic.Int64
	caps     acpServerCaps

	scrubMu   sync.RWMutex
	scrubbers map[string]func(string) string
	stderr    *cappedRing

	pendingMu sync.Mutex
	pending   map[string]*acpPendingCall

	routeMu     sync.RWMutex
	solirToACP  map[string]string
	sessionMeta map[string]*acpSessionMeta
	routes      map[string]*acpActiveSession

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
	requests map[string]acpPendingRequest
}

type acpTurnState struct {
	model            string
	text             strings.Builder
	startedTools     map[string]bool
	inputTokens      int64
	outputTokens     int64
	cacheReadTokens  int64
	cacheWriteTokens int64
	contextWindow    int64
	costUSD          float64
}

func NewACPPool(driver sandbox.Driver) *ACPPool {
	return &ACPPool{
		driver:   driver,
		idleTTL:  acpDefaultIdleTTL,
		workers:  make(map[acpPoolKey]*acpWorker),
		starting: make(map[acpPoolKey]*acpWorkerSlot),
		active:   make(map[string]*acpActiveSession),
	}
}

func acpArgs(toolID string) []string {
	switch toolID {
	case "agy":
		return []string{"acp", "--stdio"}
	case "gemini":
		return []string{"--experimental-acp"}
	case "opencode", "pi":
		return []string{"acp"}
	default:
		return nil
	}
}

func (p *ACPPool) SupportsTool(toolID string) bool {
	return acpArgs(normalizeToolID(toolID)) != nil
}

func (p *ACPPool) RunTurn(ctx context.Context, req TurnRequest, sink EventSink) (TurnResult, error) {
	if p.driver == nil {
		return TurnResult{}, ErrMissingDriver
	}
	parsed, err := parseTurnRequest(req, sink)
	parsed.apps = p
	if err != nil {
		return TurnResult{}, err
	}
	p.RetireIdle(-1)
	worker, err := p.acquireWorker(ctx, &parsed)
	if err != nil {
		return TurnResult{}, err
	}
	defer worker.releaseTurn()
	p.dropSessionExcept(parsed.sessionID, worker)

	worker.registerScrubber(parsed.sessionID, parsed.scrub)
	defer worker.unregisterScrubber(parsed.sessionID)

	meta, isNew, err := worker.ensureSession(ctx, &parsed)
	if err != nil {
		return TurnResult{}, err
	}
	if !isNew && parsed.resumePrompt != "" {
		parsed.prompt = parsed.resumePrompt
	}
	err = worker.configureSessionOptions(ctx, meta, &parsed)
	parsed.sink(parsed.baseEvent(EventCapabilitiesChanged))
	if err != nil {
		return TurnResult{}, fmt.Errorf("%w: %w", ErrSessionConfiguration, err)
	}

	sess := &acpActiveSession{
		solirSessionID: parsed.sessionID,
		acpSessionID:   meta.acpSessionID,
		worker:         worker,
		queue:          newBoundedQueue[acpQueuedItem](maxPausedEvents),
		requests:       make(map[string]acpPendingRequest),
	}
	if err := p.registerActiveSession(worker, sess); err != nil {
		return TurnResult{}, err
	}
	defer p.unregisterActiveSession(worker, sess)

	res, err := p.driveACPTurn(ctx, worker, sess, &parsed, isNew)
	if err == nil {
		if !worker.markPrompted(parsed.sessionID, meta.acpSessionID) {
			return TurnResult{}, ErrSessionNotActive
		}
		res.Thread = parsed.completedThread(meta.acpSessionID, parsed.runID)
	}
	return res, err
}

func (p *ACPPool) driveACPTurn(
	ctx context.Context,
	worker *acpWorker,
	sess *acpActiveSession,
	parsed *parsedTurnRequest,
	isNewSession bool,
) (TurnResult, error) {
	startEv := parsed.baseEvent(EventTurnStarted)
	startEv.Model = parsed.model
	parsed.sink(startEv)

	if !parsed.pathOnlyImage && len(parsed.images) > 0 && !worker.caps.supportsImagePrompt {
		parsed.sink(parsed.baseEvent(EventImageFallback))
	}
	promptText := formatACPUserPromptWithSystem(parsed, isNewSession, worker.caps.supportsAntigravitySystemPrompt)
	promptParams := acpSessionPromptParams{
		SessionID: sess.acpSessionID,
		Prompt:    acpContent(promptText, parsed.images, worker.caps.supportsImagePrompt),
	}
	idKey, err := worker.startPromptCall(promptParams, sess.queue)
	if err != nil {
		ev := parsed.baseEvent(EventError)
		ev.ErrMsg = parsed.scrub(err.Error())
		parsed.sink(ev)
		return TurnResult{Tier: TierStructured}, fmt.Errorf("acp session/prompt: %w", err)
	}
	defer worker.deletePending(idKey)

	state := &acpTurnState{
		model:        parsed.model,
		startedTools: make(map[string]bool),
	}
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
			clean := parsed.scrub(err.Error())
			ev := parsed.baseEvent(EventError)
			ev.ErrMsg = clean
			parsed.sink(ev)
			if rl := ClassifyRateLimitText(parsed.toolID, clean); rl != nil {
				return state.buildResult(), rl
			}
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
	sess := p.lookupActiveSession(strings.TrimSpace(sessionID))
	if sess == nil {
		return ErrSessionNotActive
	}
	pending, ok := sess.popPendingRequest(strings.TrimSpace(requestID), false)
	if !ok {
		return fmt.Errorf("%w: permission request %s not pending", ErrInvalidRequest, requestID)
	}
	if optID, hasOpt := resolveACPPermissionOptionID(pending.options, decision); hasOpt {
		return writeJSONLine(sess.worker.stdin, &sess.worker.writeMu, jsonRPCResponse{
			JSONRPC: "2.0",
			ID:      pending.rpcID,
			Result: map[string]any{
				"outcome": map[string]string{
					"outcome":  "selected",
					"optionId": optID,
				},
			},
		})
	}
	outcome := "rejected"
	if decision == "accept" || decision == "acceptForSession" {
		outcome = "approved"
	}
	return writeJSONLine(sess.worker.stdin, &sess.worker.writeMu, jsonRPCResponse{
		JSONRPC: "2.0",
		ID:      pending.rpcID,
		Result: map[string]any{
			"outcome": map[string]string{"outcome": outcome},
		},
	})
}

func (p *ACPPool) RespondUserInput(sessionID, requestID string, answers map[string][]string) error {
	if len(answers) == 0 {
		return p.RespondElicitation(sessionID, requestID, "decline", nil)
	}
	return p.RespondElicitation(sessionID, requestID, "accept", elicitationContent(answers))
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
	p.dropSessionExcept(sessionID, nil)
}

func (p *ACPPool) dropSessionExcept(sessionID string, keep *acpWorker) {
	cleanID := strings.TrimSpace(sessionID)
	if cleanID == "" {
		return
	}
	p.mu.Lock()
	if p.active[cleanID] != nil && p.active[cleanID].worker != keep {
		delete(p.active, cleanID)
	}
	workers := make([]*acpWorker, 0, len(p.workers))
	for _, w := range p.workers {
		workers = append(workers, w)
	}
	p.mu.Unlock()
	for _, w := range workers {
		if w == keep {
			continue
		}
		w.routeMu.Lock()
		acpID, ok := w.solirToACP[cleanID]
		if ok {
			delete(w.solirToACP, cleanID)
			delete(w.sessionMeta, cleanID)
			if active := w.routes[acpID]; active != nil {
				active.queue.closeWithErr(ErrSessionNotActive)
			}
			delete(w.routes, acpID)
		}
		w.routeMu.Unlock()
		if ok && w.caps.supportsCloseSession {
			if err := w.notify("session/close", acpSessionCancelParams{SessionID: acpID}); err != nil {
				slog.Debug("acp session/close failed", "sessionId", acpID, "err", err)
			}
		}
	}
}

func (p *ACPPool) RespondPermission(sessionID, requestID, outcome string) error {
	sess := p.lookupActiveSession(strings.TrimSpace(sessionID))
	if sess == nil {
		return ErrSessionNotActive
	}
	pending, ok := sess.popPendingRequest(strings.TrimSpace(requestID), false)
	if !ok {
		return fmt.Errorf("%w: permission request %s not pending", ErrInvalidRequest, requestID)
	}
	return writeJSONLine(sess.worker.stdin, &sess.worker.writeMu, jsonRPCResponse{
		JSONRPC: "2.0",
		ID:      pending.rpcID,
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
	pending, ok := sess.popPendingRequest(strings.TrimSpace(requestID), true)
	if !ok {
		return fmt.Errorf("%w: elicitation request %s not pending", ErrInvalidRequest, requestID)
	}
	return writeJSONLine(sess.worker.stdin, &sess.worker.writeMu, jsonRPCResponse{
		JSONRPC: "2.0",
		ID:      pending.rpcID,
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
	wantTool := normalizeToolID(toolID)
	wantWork := strings.TrimSpace(workDir)
	p.mu.Lock()
	var matched *acpWorker
	for key, w := range p.workers {
		if key.toolID == wantTool && key.workDir == wantWork {
			matched = w
			break
		}
	}
	p.mu.Unlock()
	if matched == nil {
		return nil
	}
	return matched.stderr.snapshotLines()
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
	key := acpPoolKey{
		toolID:       parsed.toolID,
		workDir:      parsed.workDir,
		isolationKey: parsed.workerIsolationKey,
	}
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

func (p *ACPPool) spawnACPWorker(
	ctx context.Context,
	key acpPoolKey,
	parsed *parsedTurnRequest,
) (*acpWorker, error) {
	args := acpArgs(key.toolID)
	if args == nil {
		return nil, fmt.Errorf("%w: unknown ACP tool %q", ErrInvalidRequest, key.toolID)
	}
	workerCtx, workerCancel := context.WithCancel(context.Background())
	if key.toolID == "agy" {
		args = append(args, mapACPAgyAddDirs(parsed.workDir, parsed.attachments)...)
	}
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
		key:         key,
		prepared:    prepared,
		cancel:      workerCancel,
		stdin:       stdin,
		scrubbers:   map[string]func(string) string{parsed.sessionID: parsed.scrub},
		stderr:      newCappedRing(defaultStderrCap),
		pending:     make(map[string]*acpPendingCall),
		solirToACP:  make(map[string]string),
		sessionMeta: make(map[string]*acpSessionMeta),
		routes:      make(map[string]*acpActiveSession),
		stderrDone:  make(chan struct{}),
		doneCh:      make(chan struct{}),
		onRetire:    p.detachWorker,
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
	defer p.mu.Unlock()
	if p.closed {
		return ErrAdapterClosed
	}
	w.routeMu.Lock()
	defer w.routeMu.Unlock()
	if p.active[sess.solirSessionID] != nil || w.solirToACP[sess.solirSessionID] != sess.acpSessionID || w.broken.Load() {
		return ErrSessionNotActive
	}
	p.active[sess.solirSessionID] = sess
	w.routes[sess.acpSessionID] = sess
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
	raw, err := w.call(initCtx, "initialize", acpInitParams{
		ProtocolVersion: acpProtocolVersion,
		ClientCapabilities: acpClientCaps{
			Elicitation: acpElicitationCapabilities{Form: struct{}{}},
			FS:          acpFSCaps{ReadTextFile: false, WriteTextFile: false},
			Terminal:    false,
		},
		ClientInfo: acpClientInfoSpec{Name: "solir", Version: "1.0.0"},
	})
	if err != nil {
		return fmt.Errorf("acp initialize: %w", err)
	}
	var init acpInitResult
	if json.Unmarshal(raw, &init) != nil || (init.ProtocolVersion != 0 && init.ProtocolVersion != acpProtocolVersion) {
		return errors.New("invalid ACP initialization")
	}
	w.caps = init.capabilities()
	return nil
}

func (w *acpWorker) ensureSession(ctx context.Context, parsed *parsedTurnRequest) (*acpSessionMeta, bool, error) {
	w.routeMu.RLock()
	existing := w.sessionMeta[parsed.sessionID]
	w.routeMu.RUnlock()
	if existing != nil && existing.acpSessionID != "" {
		if existing.account != parsed.threadAccount() || (parsed.thread != nil && existing.prompted && parsed.resumeID() != existing.acpSessionID) {
			return nil, false, ErrSessionNotActive
		}
		return existing, !existing.prompted, nil
	}

	return w.openSession(ctx, parsed)
}

func (w *acpWorker) openSession(ctx context.Context, parsed *parsedTurnRequest) (*acpSessionMeta, bool, error) {
	params := acpSessionNewParams{
		Cwd:        parsed.workDir,
		MCPServers: buildACPMCPServers(parsed.mcpServers, parsed.env),
	}
	if !isAutoOrEmptyModel(parsed.model) {
		params.Model = parsed.model
	}
	if parsed.systemPrompt != "" && w.caps.supportsAntigravitySystemPrompt {
		params.Meta = map[string]any{
			"antigravity": map[string]any{
				"systemPrompt": map[string]any{
					"append": parsed.systemPrompt,
				},
			},
		}
	}

	method := "session/new"
	if id := parsed.resumeID(); id != "" && w.caps.restoreMethod != "" {
		method = w.caps.restoreMethod
		params.SessionID = id
		params.Model = ""
	}
	raw, err := w.call(ctx, method, params)
	if err != nil {
		return nil, false, fmt.Errorf("acp %s: %w", method, err)
	}
	return w.bindSession(parsed, params.SessionID, raw)
}

func (w *acpWorker) bindSession(parsed *parsedTurnRequest, resumed string, raw json.RawMessage) (*acpSessionMeta, bool, error) {
	var res acpSessionNewResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, false, fmt.Errorf("decode ACP session: %w", err)
	}
	if resumed != "" {
		if res.SessionID != "" && res.SessionID != resumed {
			return nil, false, ErrSessionNotActive
		}
		res.SessionID = resumed
	}
	meta := parseACPNewSessionMeta(res)
	meta.account = parsed.threadAccount()
	meta.prompted = resumed != ""
	if meta.acpSessionID == "" {
		return nil, false, errors.New("acp session/new returned empty sessionId")
	}

	w.routeMu.Lock()
	for sid, id := range w.solirToACP {
		if sid != parsed.sessionID && id == meta.acpSessionID {
			w.routeMu.Unlock()
			return nil, false, errors.New("ACP session already bound")
		}
	}
	w.solirToACP[parsed.sessionID] = meta.acpSessionID
	w.sessionMeta[parsed.sessionID] = meta
	w.routeMu.Unlock()
	return meta, !meta.prompted, nil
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
	if env.Method == "session/update" && w.applySessionUpdate(acpSessionID, env.Params) {
		env = jsonRPCEnvelope{Method: "solir/capabilities"}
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

func (s *acpActiveSession) recordPendingRequest(requestID string, rpcID json.RawMessage, options []acpPermOption, elicitation bool) bool {
	if requestID == "" || len(rpcID) == 0 {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.requests[requestID]; ok {
		return false
	}
	s.requests[requestID] = acpPendingRequest{elicitation: elicitation,
		rpcID:   append(json.RawMessage(nil), rpcID...),
		options: append([]acpPermOption(nil), options...),
	}
	return true
}

func (s *acpActiveSession) popPendingRequest(requestID string, elicitation bool) (acpPendingRequest, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	req, ok := s.requests[requestID]
	if req.elicitation != elicitation {
		return acpPendingRequest{}, false
	}
	if ok {
		delete(s.requests, requestID)
	}
	return req, ok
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
	case "solir/capabilities":
		parsed.sink(parsed.baseEvent(EventCapabilitiesChanged))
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
		handleACPToolUpdate(u, parsed, state)
	case "plan":
		handleACPPlanUpdate(u, parsed)
	case "usage_update":
		applyACPUsageUpdate(u, parsed, state)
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

func handleACPToolUpdate(u *acpSessionUpdate, parsed *parsedTurnRequest, state *acpTurnState) {
	contentText, diffs := parseACPUpdateContent(u.Content)
	if u.Diff != "" {
		added, deleted := countUnifiedDiffLines(u.Diff)
		diffs = append([]acpDiffContent{{Diff: u.Diff, Added: added, Deleted: deleted}}, diffs...)
	}
	emitACPDiffEvents(u, diffs, parsed)

	if len(diffs) > 0 && u.Status == "" && contentText == "" && len(u.RawOutput) == 0 {
		return
	}
	emitACPToolLifecycleEvent(u, contentText, parsed, state)
}

func emitACPDiffEvents(u *acpSessionUpdate, diffs []acpDiffContent, parsed *parsedTurnRequest) {
	locPaths := extractACPLocationPaths(u.Locations)
	defaultPath := ""
	if len(locPaths) > 0 {
		defaultPath = locPaths[0]
	}
	for idx, d := range diffs {
		ev := parsed.baseEvent(EventDiff)
		ev.BlockID = u.ToolCallID
		if idx > 0 && ev.BlockID != "" {
			ev.BlockID = fmt.Sprintf("%s-diff-%d", ev.BlockID, idx)
		}
		ev.Title = firstNonEmpty(u.Title, u.Name, u.Kind, "diff")
		ev.FilePath = firstNonEmpty(d.Path, defaultPath)
		ev.ToolKind = "edit"
		ev.AddedLines = d.Added
		ev.DeletedLines = d.Deleted
		ev.Text = parsed.scrub(d.Diff)
		parsed.sink(ev)
	}
}

func emitACPToolLifecycleEvent(u *acpSessionUpdate, contentText string, parsed *parsedTurnRequest, state *acpTurnState) {
	toolStatus, terminal, isErr := normalizeACPToolStatus(u.Status)
	rawOutText, exitCode, hasExit := extractACPRawOutput(u.RawOutput)
	outText := firstNonEmpty(contentText, rawOutText, u.Text)
	cmdText := extractACPRawCommand(u.RawInput)
	locPaths := extractACPLocationPaths(u.Locations)
	filePath := ""
	if len(locPaths) > 0 {
		filePath = locPaths[0]
	}

	kind := EventToolCall
	alreadyStarted := u.ToolCallID != "" && state.startedTools[u.ToolCallID]
	if terminal {
		kind = EventToolCompleted
	} else if alreadyStarted && outText != "" {
		kind = EventToolDelta
	}
	if u.ToolCallID != "" {
		state.startedTools[u.ToolCallID] = true
	}

	ev := parsed.baseEvent(kind)
	ev.BlockID = u.ToolCallID
	ev.Title = firstNonEmpty(u.Title, u.Name, u.Kind, "tool_call")
	ev.ToolKind = mapACPToolKind(u.Kind, u.Name)
	ev.ToolStatus = toolStatus
	ev.Command = parsed.scrub(cmdText)
	ev.FilePath = filePath
	ev.ExitCode = exitCode
	ev.HasExitCode = hasExit
	ev.IsError = isErr || (hasExit && exitCode != 0)
	ev.Text = parsed.scrub(firstNonEmpty(outText, toolStatus))
	if terminal {
		parsed.attachEmbeddedApp(&ev, u.RawInput, u.RawOutput)
	}
	parsed.sink(ev)
}

func handleACPPlanUpdate(u *acpSessionUpdate, parsed *parsedTurnRequest) {
	steps := make([]PlanStepEvent, 0, len(u.Entries))
	objective := ""
	for idx, entry := range u.Entries {
		title := parsed.scrub(entry.Content)
		status := firstNonEmpty(entry.Status, "pending")
		steps = append(steps, PlanStepEvent{
			ID:     parseACPPlanStepID(entry.ID, idx),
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

func (p *parsedTurnRequest) coordinatorDispatch(call *acpPermToolCall) bool {
	if call == nil || call.Kind != "execute" || call.Name != "call_mcp_tool" || !bytes.Equal(call.RawInput, call.Args) {
		return false
	}
	var input struct {
		ServerName, ToolName string
		Arguments            map[string]json.RawMessage
	}
	if json.Unmarshal(call.RawInput, &input) != nil || input.ServerName != "solir-coordinator" || input.ToolName != "project_dispatch_thread" || len(input.Arguments) == 0 {
		return false
	}
	return p.hasCoordinatorServer(input.ServerName)
}

func (p *parsedTurnRequest) hasCoordinatorServer(name string) bool {
	spec := p.execSpecBase
	if p.toolID != "agy" || !p.readOnly || spec.CoordinatorBinary == "" || spec.CoordinatorSocket == "" || p.sessionID == "" {
		return false
	}
	for _, server := range p.mcpServers {
		if server.Name == name && server.Command == spec.CoordinatorBinary && len(server.Args) == 7 && server.Args[4] != "" {
			return slices.Equal(server.Args, []string{"coordinator-mcp", "--socket", spec.CoordinatorSocket, "--project-id", server.Args[4], "--session-id", p.sessionID})
		}
	}
	return false
}

func handleACPPermissionRequest(env jsonRPCEnvelope, sess *acpActiveSession, parsed *parsedTurnRequest) {
	var p acpPermissionParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		return
	}
	toolCallID, title, kind, scope := extractACPPermFields(p)
	reqID := firstNonEmpty(p.RequestID, toolCallID, normalizeRPCID(env.ID))
	if !sess.recordPendingRequest(reqID, env.ID, p.Options, false) {
		return
	}

	ev := parsed.baseEvent(EventApprovalNeeded)
	ev.BlockID = reqID
	ev.Approval = &ApprovalPrompt{
		CoordinatorDispatch: parsed.coordinatorDispatch(p.ToolCall),
		RequestID:           reqID,
		Kind:                firstNonEmpty(kind, "permission"),
		Target:              parsed.scrub(title),
		ImpactScope:         parsed.scrub(scope),
	}
	parsed.sink(ev)
}

func extractACPPermFields(p acpPermissionParams) (string, string, string, string) {
	if p.ToolCall == nil {
		return "", "", "permission", p.Scope
	}
	locs := extractACPLocationPaths(p.ToolCall.Locations)
	scope := firstNonEmpty(p.Scope, strings.Join(locs, ", "))
	title := firstNonEmpty(p.ToolCall.Title, extractACPRawCommand(p.ToolCall.RawInput))
	return p.ToolCall.ToolCallID, title, p.ToolCall.Kind, scope
}

func handleACPElicitationRequest(env jsonRPCEnvelope, sess *acpActiveSession, parsed *parsedTurnRequest) {
	var p acpElicitationParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		return
	}
	reqID := firstNonEmpty(p.ElicitationID, normalizeRPCID(env.ID))
	if p.Mode != "" && p.Mode != "form" {
		if err := writeJSONLine(sess.worker.stdin, &sess.worker.writeMu, jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]string{"action": "decline"}}); err != nil {
			sess.worker.failAll(err)
		}
		return
	}
	if !sess.recordPendingRequest(reqID, env.ID, nil, true) {
		return
	}

	ev := parsed.baseEvent(EventUserInputNeeded)
	ev.BlockID = reqID
	ev.UserInput = elicitationPrompt(reqID, p.Message, p.RequestedSchema, parsed.scrub)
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
		extra := ""
		var rpcErr *jsonRPCError
		if errors.As(rep.err, &rpcErr) && len(rpcErr.Data) > 0 {
			extra = parsed.scrub(string(rpcErr.Data))
		}
		if rl := ClassifyRateLimitText(parsed.toolID, clean+" "+extra); rl != nil {
			rl.RawMessage = clean
			return state.buildResult(), rl
		}
		return state.buildResult(), rep.err
	}
	if err := applyACPPromptResult(rep.result, parsed, state); err != nil {
		return state.buildResult(), err
	}
	finalRes := state.buildResult()
	ev := parsed.baseEvent(EventTurnCompleted)
	ev.Text = finalRes.Text
	ev.Model = finalRes.Model
	ev.InputTokens = finalRes.InputTokens
	ev.OutputTokens = finalRes.OutputTokens
	ev.CacheReadTokens = finalRes.CacheReadTokens
	ev.CacheWriteTokens = finalRes.CacheWriteTokens
	ev.ContextWindow = finalRes.ContextWindow
	ev.CostUSD = finalRes.CostUSD
	parsed.sink(ev)
	return finalRes, nil
}

func applyACPPromptResult(raw json.RawMessage, parsed *parsedTurnRequest, state *acpTurnState) error {
	var res acpPromptResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return errors.New("invalid ACP prompt response")
	}
	if res.StopReason == "cancelled" || res.StopReason == "canceled" {
		return context.Canceled
	}
	if res.Model != "" {
		state.model = res.Model
	}
	if state.text.Len() == 0 && res.Text != "" {
		state.text.WriteString(parsed.scrub(res.Text))
	}
	applyACPUsage(res.Usage, state)
	return nil
}

func extractACPUpdateText(u *acpSessionUpdate) string {
	text, _ := parseACPUpdateContent(u.Content)
	if text != "" {
		return text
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
	if readTok := max(usage.CacheReadTokens, usage.CachedReadTokens); readTok > 0 {
		state.cacheReadTokens = readTok
	}
	if writeTok := max(usage.CacheWriteTokens, usage.CachedWriteTokens); writeTok > 0 {
		state.cacheWriteTokens = writeTok
	}
	if usage.ContextWindow > 0 {
		state.contextWindow = usage.ContextWindow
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
		ContextWindow:    s.contextWindow,
		CostUSD:          s.costUSD,
		Tier:             TierStructured,
	}
}
