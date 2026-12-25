package adapters

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	maxCodexQueuedEvents = 256
	maxCodexLineBytes    = 16 << 20
	codexInitTimeout     = 15 * time.Second
	codexControlTimeout  = 10 * time.Second
	codexCancelTimeout   = 2 * time.Second
)

type CodexAppServerAdapter struct {
	EmbeddedApps
	ImageResults

	driver sandbox.Driver

	mu      sync.Mutex
	closed  bool
	workers map[codexWorkerKey]*codexWorker
	active  map[string]*codexActiveTurn
}

type codexWorkerKey struct {
	binaryPath   string
	workDir      string
	isolationKey string
	readOnly     bool
	allowDirect  bool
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

	stateMu   sync.Mutex
	processMu sync.Mutex
	owners    map[string]processOwner
	threads   map[string]string
	turns     map[string]*codexActiveTurn

	broken     atomic.Bool
	stderrDone chan struct{}
	doneCh     chan struct{}
	onExit     func(*codexWorker)
}

type codexPendingApproval struct {
	rpcID       json.RawMessage
	method      string
	permissions json.RawMessage
}

type codexQueuedEvent struct {
	turnID   string
	envelope jsonRPCEnvelope
	rawImage *codexItemParams
}

type codexActiveTurn struct {
	sessionID string
	threadID  string
	worker    *codexWorker
	queue     *boundedQueue[codexQueuedEvent]

	mu         sync.Mutex
	turnID     string
	approvals  map[string]codexPendingApproval
	userInputs map[string]json.RawMessage
}

type codexTurnState struct {
	images            codexTurnImages
	fileTargets       map[string]string
	model             string
	lastMessageItemID string
	itemPhases        map[string]string
	itemStartedAt     map[string]time.Time
	streamedItems     map[string]bool
	text              strings.Builder
	inputTokens       int64
	outputTokens      int64
	cacheReadTokens   int64
	cacheWriteTokens  int64
	contextWindow     int64
	costUSD           float64
	lastErrMsg        string
	lastRateLimit     *RateLimitError
}

type codexInitializeParams struct {
	ClientInfo   codexClientInfo `json:"clientInfo"`
	Capabilities map[string]bool `json:"capabilities,omitempty"`
}

type codexClientInfo struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

type codexThreadStartParams struct {
	RawEvents             bool            `json:"experimentalRawEvents,omitempty"`
	Config                map[string]bool `json:"config,omitempty"`
	Cwd                   string          `json:"cwd,omitempty"`
	Model                 string          `json:"model,omitempty"`
	DeveloperInstructions string          `json:"developerInstructions,omitempty"`
	ApprovalPolicy        string          `json:"approvalPolicy,omitempty"`
	ApprovalsReviewer     string          `json:"approvalsReviewer,omitempty"`
	Sandbox               string          `json:"sandbox,omitempty"`
	Ephemeral             bool            `json:"ephemeral,omitempty"`
}

type codexThreadStartResult struct {
	ThreadID string `json:"threadId"`
	Thread   *struct {
		ID string `json:"id"`
	} `json:"thread"`
}

type codexInputItem struct {
	Type string `json:"type"`
	Text string `json:"text,omitempty"`
	Path string `json:"path,omitempty"`
	URL  string `json:"url,omitempty"`
}

type codexCollaborationSettings struct {
	Model string `json:"model,omitempty"`
}

type codexCollaborationMode struct {
	Mode     string                      `json:"mode"`
	Settings *codexCollaborationSettings `json:"settings,omitempty"`
}

type codexSandboxPolicy struct {
	Type          string `json:"type"`
	NetworkAccess string `json:"networkAccess"`
}

func (w *codexWorker) turnSandbox(p *parsedTurnRequest) *codexSandboxPolicy {
	if !w.key.readOnly || w.key.allowDirect || !p.readOnly || p.sandboxMode != "" {
		return nil
	}
	if w.prepared == nil || w.prepared.Cmd == nil || w.prepared.Cmd.Path != "/usr/bin/sandbox-exec" {
		return nil
	}
	return &codexSandboxPolicy{Type: "externalSandbox", NetworkAccess: "restricted"}
}

type codexTurnStartParams struct {
	SandboxPolicy     *codexSandboxPolicy     `json:"sandboxPolicy,omitempty"`
	ThreadID          string                  `json:"threadId"`
	Input             []codexInputItem        `json:"input"`
	Model             string                  `json:"model,omitempty"`
	Effort            string                  `json:"effort,omitempty"`
	CollaborationMode *codexCollaborationMode `json:"collaborationMode,omitempty"`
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
	ItemID      string          `json:"itemId"`
	Delta       string          `json:"delta"`
	Objective   string          `json:"objective"`
	Explanation string          `json:"explanation"`
	Steps       []codexPlanStep `json:"steps"`
	Plan        []codexPlanStep `json:"plan"`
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
	Patch  string `json:"patch"`
	Title  string `json:"title"`
}

type codexTokenUsageParams struct {
	InputTokens           int64                `json:"inputTokens"`
	OutputTokens          int64                `json:"outputTokens"`
	CachedInputTokens     int64                `json:"cachedInputTokens"`
	CacheWriteTokens      int64                `json:"cacheWriteTokens"`
	CacheWriteInputTokens int64                `json:"cacheWriteInputTokens"`
	CostUSD               float64              `json:"costUsd"`
	TokenUsage            *codexTokenUsageBox  `json:"tokenUsage"`
	Usage                 *codexTokenBreakdown `json:"usage"`
}

type codexTokenUsageBox struct {
	Total              *codexTokenBreakdown `json:"total"`
	Last               *codexTokenBreakdown `json:"last"`
	ModelContextWindow int64                `json:"modelContextWindow"`
}

type codexTokenBreakdown struct {
	InputTokens           int64   `json:"inputTokens"`
	OutputTokens          int64   `json:"outputTokens"`
	CachedInputTokens     int64   `json:"cachedInputTokens"`
	CacheWriteTokens      int64   `json:"cacheWriteTokens"`
	CacheWriteInputTokens int64   `json:"cacheWriteInputTokens"`
	CostUSD               float64 `json:"costUsd"`
}

type codexApprovalParams struct {
	RequestID   string          `json:"requestId"`
	ApprovalID  string          `json:"approvalId"`
	ItemID      string          `json:"itemId"`
	CallID      string          `json:"callId"`
	Kind        string          `json:"kind"`
	Command     string          `json:"command"`
	ParsedCmd   []string        `json:"parsedCmd"`
	Target      string          `json:"target"`
	GrantRoot   string          `json:"grantRoot"`
	Cwd         string          `json:"cwd"`
	Reason      string          `json:"reason"`
	ImpactScope string          `json:"impactScope"`
	Permissions json.RawMessage `json:"permissions"`
}

type codexErrorDetail struct {
	Message        string          `json:"message"`
	CodexErrorInfo json.RawMessage `json:"codexErrorInfo,omitempty"`
}

type codexErrorNotificationParams struct {
	WillRetry bool              `json:"willRetry"`
	Error     *codexErrorDetail `json:"error"`
}

type codexTurnCompletedParams struct {
	ThreadID string            `json:"threadId"`
	Status   string            `json:"status"`
	Text     string            `json:"text"`
	Error    *codexErrorDetail `json:"error"`
	Turn     *struct {
		ID     string            `json:"id"`
		Status string            `json:"status"`
		Error  *codexErrorDetail `json:"error"`
	} `json:"turn"`
}

func NewCodexAppServerAdapter(driver sandbox.Driver) *CodexAppServerAdapter {
	return &CodexAppServerAdapter{
		driver:  driver,
		workers: make(map[codexWorkerKey]*codexWorker),
		active:  make(map[string]*codexActiveTurn),
	}
}

func (a *CodexAppServerAdapter) SupportsTool(toolID string) bool {
	return normalizeToolID(toolID) == "codex"
}

func (a *CodexAppServerAdapter) RunTurn(ctx context.Context, req TurnRequest, sink EventSink) (TurnResult, error) {
	if a.driver == nil {
		return TurnResult{}, ErrMissingDriver
	}
	parsed, err := parseTurnRequest(req, sink)
	parsed.apps = a
	parsed.imageProvider = a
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
		sessionID:  parsed.sessionID,
		threadID:   threadID,
		worker:     worker,
		queue:      newBoundedQueue[codexQueuedEvent](maxCodexQueuedEvents),
		approvals:  make(map[string]codexPendingApproval),
		userInputs: make(map[string]json.RawMessage),
	}
	if err := a.registerActiveTurn(worker, turn); err != nil {
		return TurnResult{}, err
	}
	defer a.unregisterActiveTurn(worker, turn)

	res, err := a.driveCodexTurn(ctx, worker, turn, &parsed)
	if err != nil || turn.getTurnID() == "" {
		return res, err
	}
	if parsed.thread != nil && parsed.thread.Account != "" {
		res.Thread = &ThreadReference{Account: parsed.thread.Account, ThreadID: threadID, TurnID: turn.getTurnID()}
	}
	res.Predict = worker.predictor(&parsed, threadID, turn.getTurnID())
	return res, nil
}

func (a *CodexAppServerAdapter) driveCodexTurn(
	ctx context.Context,
	worker *codexWorker,
	turn *codexActiveTurn,
	parsed *parsedTurnRequest,
) (TurnResult, error) {
	wireModel := resolveCodexWireModel(parsed.model)
	startParams := codexTurnStartParams{
		SandboxPolicy:     worker.turnSandbox(parsed),
		ThreadID:          turn.threadID,
		Input:             buildCodexTurnInput(parsed.prompt, parsed.attachments, parsed.images...),
		Model:             wireModel,
		Effort:            parsed.effort,
		CollaborationMode: buildCodexCollaborationMode(parsed.collaborationMode, wireModel),
	}
	rawResp, err := worker.call(ctx, "turn/start", startParams)
	if err != nil {
		clean := parsed.scrub(err.Error())
		ev := parsed.baseEvent(EventError)
		ev.ErrMsg = clean
		parsed.sink(ev)
		if rl := ClassifyRateLimitText(parsed.toolID, clean); rl != nil {
			return TurnResult{Tier: TierStructured}, rl
		}
		return TurnResult{Tier: TierStructured}, fmt.Errorf("codex turn/start: %w", err)
	}
	turn.setTurnID(parseCodexTurnID(rawResp))

	startEv := parsed.baseEvent(EventTurnStarted)
	startEv.Model = wireModel
	parsed.sink(startEv)

	parsed.readApp = appReader(ctx, worker, turn.threadID)
	state := &codexTurnState{model: wireModel, images: newCodexTurnImages(ctx, worker.call, turn.threadID, turn.getTurnID())}
	return consumeCodexTurnQueue(ctx, worker, turn, parsed, state)
}

func consumeCodexTurnQueue(
	ctx context.Context,
	worker *codexWorker,
	turn *codexActiveTurn,
	parsed *parsedTurnRequest,
	state *codexTurnState,
) (TurnResult, error) {
	turnID := turn.getTurnID()
	for {
		event, ok, err := turn.queue.pop(ctx)
		if err != nil {
			if ctx.Err() != nil {
				sendBestEffortCodexInterrupt(worker, turn)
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
		if event.turnID != "" && turnID != "" && event.turnID != turnID {
			continue
		}
		if p := event.rawImage; p != nil {
			if state.images.matches(p.ThreadID, p.TurnID) {
				handleGeneratedImage("rawResponseItem/completed", p.Item, parsed, state)
			}
			continue
		}
		done, turnErr := handleCodexEnvelope(event.envelope, turn, parsed, state)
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
	pending, ok := turn.popApproval(strings.TrimSpace(requestID))
	if !ok {
		return fmt.Errorf("%w: approval request %s not pending", ErrInvalidRequest, requestID)
	}
	result := buildCodexApprovalResponsePayload(pending, decision)
	return writeJSONLine(turn.worker.stdin, &turn.worker.writeMu, jsonRPCResponse{
		JSONRPC: "2.0",
		ID:      pending.rpcID,
		Result:  result,
	})
}

func (a *CodexAppServerAdapter) RespondUserInput(sessionID, requestID string, answers map[string][]string) error {
	turn := a.lookupActiveTurn(strings.TrimSpace(sessionID))
	if turn == nil {
		return ErrSessionNotActive
	}
	rpcID, ok := turn.popUserInput(strings.TrimSpace(requestID))
	if !ok {
		return fmt.Errorf("%w: user input request %s not pending", ErrInvalidRequest, requestID)
	}
	payload := buildCodexUserInputResponsePayload(answers)
	return writeJSONLine(turn.worker.stdin, &turn.worker.writeMu, jsonRPCResponse{
		JSONRPC: "2.0",
		ID:      rpcID,
		Result:  payload,
	})
}

func (a *CodexAppServerAdapter) CompactThread(ctx context.Context, sessionID string) error {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return ErrSessionNotActive
	}
	worker, threadID := a.lookupThreadWorker(sid)
	if worker == nil || threadID == "" {
		return ErrSessionNotActive
	}
	compactCtx, cancel := context.WithTimeout(ctx, codexControlTimeout)
	defer cancel()
	_, err := worker.call(compactCtx, "thread/compact/start", map[string]string{"threadId": threadID})
	return err
}

func (a *CodexAppServerAdapter) lookupThreadWorker(sessionID string) (*codexWorker, string) {
	a.mu.Lock()
	workers := make([]*codexWorker, 0, len(a.workers))
	for _, w := range a.workers {
		if !w.broken.Load() {
			workers = append(workers, w)
		}
	}
	a.mu.Unlock()
	for _, w := range workers {
		w.stateMu.Lock()
		tid := w.threads[sessionID]
		w.stateMu.Unlock()
		if tid != "" {
			return w, tid
		}
	}
	return nil, ""
}

func (a *CodexAppServerAdapter) HasThread(sessionID string) bool {
	_, id := a.lookupThreadWorker(strings.TrimSpace(sessionID))
	return id != ""
}

func (a *CodexAppServerAdapter) DropSession(sessionID string) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return
	}
	a.mu.Lock()
	workers := make([]*codexWorker, 0, len(a.workers))
	for _, w := range a.workers {
		workers = append(workers, w)
	}
	a.mu.Unlock()
	for _, w := range workers {
		w.stateMu.Lock()
		delete(w.threads, sid)
		delete(w.owners, sid)
		w.stateMu.Unlock()
	}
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
	key := codexWorkerKey{
		binaryPath:   parsed.binaryPath,
		workDir:      parsed.workDir,
		isolationKey: parsed.workerIsolationKey,
		readOnly:     parsed.execSpecBase.ReadOnlyWorkDir, allowDirect: parsed.execSpecBase.AllowDirect,
	}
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
	args := append([]string{"app-server", "--listen", "stdio://"}, parsed.extraArgs...)
	spec := parsed.execSpec(args)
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
		ClientInfo:   codexClientInfo{Name: "solir", Version: "1.0.0"},
		Capabilities: map[string]bool{"experimentalApi": true},
	})
	if err != nil {
		return fmt.Errorf("codex initialize: %w", err)
	}
	if err := w.notify("initialized", struct{}{}); err != nil {
		return fmt.Errorf("codex initialized notification: %w", err)
	}
	return nil
}

func (w *codexWorker) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	return w.callID(ctx, w.seq.Add(1), method, params)
}

func (w *codexWorker) callID(ctx context.Context, id int64, method string, params any) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if w.broken.Load() {
		return nil, errors.New("codex worker is closed")
	}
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
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 0, 64*1024), maxCodexLineBytes)
	for sc.Scan() {
		line := bytes.TrimSpace(sc.Bytes())
		if len(line) == 0 || line[0] != '{' {
			continue
		}
		w.dispatchLine(line)
	}
	scanErr := sc.Err()
	if scanErr != nil {
		w.broken.Store(true)
		w.cancel()
	}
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

func (w *codexWorker) dispatchLine(line []byte) {
	var env jsonRPCEnvelope
	if err := json.Unmarshal(line, &env); err != nil {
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
	if env.Method == "rawResponseItem/completed" {
		image := codexRawImage(env.Params)
		if image == nil {
			return
		}
		if turn := w.lookupTurnForThread(image.ThreadID); turn != nil {
			turn.queue.push(codexQueuedEvent{rawImage: image}, false)
		}
		return
	}
	var h codexNotificationHeader
	if json.Unmarshal(env.Params, &h) != nil {
		return
	}
	if h.Turn != nil {
		h.ThreadID = firstNonEmpty(h.ThreadID, h.Turn.ThreadID)
		h.TurnID = firstNonEmpty(h.TurnID, h.Turn.ID)
	}
	turn := w.lookupTurnForThread(h.ThreadID)
	if turn == nil {
		return
	}
	terminal := isCodexPriorityMethod(env.Method)
	turn.queue.push(codexQueuedEvent{envelope: env, turnID: h.TurnID}, terminal)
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

func (t *codexActiveTurn) recordApproval(requestID string, pending codexPendingApproval) {
	if requestID == "" || len(pending.rpcID) == 0 {
		return
	}
	t.mu.Lock()
	t.approvals[requestID] = codexPendingApproval{
		rpcID:       append(json.RawMessage(nil), pending.rpcID...),
		method:      pending.method,
		permissions: append(json.RawMessage(nil), pending.permissions...),
	}
	t.mu.Unlock()
}

func (t *codexActiveTurn) popApproval(requestID string) (codexPendingApproval, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	item, ok := t.approvals[requestID]
	if ok {
		delete(t.approvals, requestID)
	}
	return item, ok
}

func (t *codexActiveTurn) recordUserInput(requestID string, rpcID json.RawMessage) {
	if requestID == "" || len(rpcID) == 0 {
		return
	}
	t.mu.Lock()
	if t.userInputs == nil {
		t.userInputs = make(map[string]json.RawMessage)
	}
	t.userInputs[requestID] = append(json.RawMessage(nil), rpcID...)
	t.mu.Unlock()
}

func (t *codexActiveTurn) popUserInput(requestID string) (json.RawMessage, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	rpcID, ok := t.userInputs[requestID]
	if ok {
		delete(t.userInputs, requestID)
	}
	return rpcID, ok
}

func isCodexPriorityMethod(method string) bool {
	switch method {
	case "turn/completed",
		"item/commandExecution/requestApproval",
		"item/fileChange/requestApproval",
		"item/permissions/requestApproval",
		"item/tool/requestUserInput",
		"execCommandApproval",
		"applyPatchApproval":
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
	case "item/reasoning/delta", "item/reasoning/summaryTextDelta", "item/reasoning/textDelta":
		handleCodexReasoningDelta(env.Params, parsed, state)
	case "item/reasoning/summaryPartAdded":
		handleCodexReasoningSummaryPartAdded(env.Params, parsed, state)
	case "item/commandExecution/outputDelta", "item/fileChange/outputDelta":
		handleCodexToolOutputDelta(env.Params, parsed)
	case "item/plan/delta", "turn/plan/updated":
		handleCodexPlanDelta(env.Params, parsed)
	case "turn/diff/updated", "item/fileChange/patchUpdated":
		handleCodexDiffUpdated(env.Params, parsed)
	case "thread/tokenUsage/updated":
		handleCodexTokenUsage(env.Params, parsed, state)
	case "item/started", "item/completed":
		handleCodexItemEvent(env.Method, env.Params, parsed, state)
	case "turn/completed":
		return true, handleCodexTurnCompleted(env.Params, parsed, state)
	default:
		handleCodexControlEnvelope(env, turn, parsed, state)
	}
	return false, nil
}

func handleCodexControlEnvelope(env jsonRPCEnvelope, turn *codexActiveTurn, parsed *parsedTurnRequest, state *codexTurnState) {
	switch env.Method {
	case "item/commandExecution/requestApproval",
		"item/fileChange/requestApproval",
		"item/permissions/requestApproval",
		"execCommandApproval",
		"applyPatchApproval":
		handleCodexApprovalRequest(env, turn, parsed, state)
	case "item/tool/requestUserInput":
		handleCodexUserInputRequest(env, turn, parsed)
	case "error":
		handleCodexErrorNotification(env.Params, parsed, state)
	}
}

func handleCodexMessageDelta(raw json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexDeltaParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	chunk := firstNonEmptyRaw(p.Delta, p.Text)
	if chunk == "" {
		return
	}
	clean := parsed.scrub(chunk)
	state.appendTurnText(p.ItemID, clean)
	ev := parsed.baseEvent(EventTextDelta)
	ev.BlockID = p.ItemID
	ev.Phase = state.itemPhase(p.ItemID, "")
	ev.Text = clean
	ev.Model = state.model
	parsed.sink(ev)
}

func handleCodexReasoningDelta(raw json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexDeltaParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	chunk := firstNonEmptyRaw(p.Delta, p.Summary, p.Text)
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
	cleanDelta := parsed.scrub(firstNonEmpty(p.Delta, p.Explanation))
	ev := parsed.baseEvent(EventPlanUpdated)
	ev.BlockID = p.ItemID
	ev.Text = cleanDelta
	ev.PlanObjective = parsed.scrub(firstNonEmpty(p.Objective, p.Explanation, cleanDelta))
	ev.PlanSteps = steps
	parsed.sink(ev)
}

func handleCodexDiffUpdated(raw json.RawMessage, parsed *parsedTurnRequest) {
	var p codexDiffParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	diffText := firstNonEmptyRaw(p.Diff, p.Patch)
	if diffText == "" {
		return
	}
	cleanDiff := parsed.scrub(diffText)
	added, deleted := countUnifiedDiffLines(cleanDiff)
	filePath := extractFirstDiffFilePath(cleanDiff)
	ev := parsed.baseEvent(EventDiff)
	ev.BlockID = p.ItemID
	ev.Title = firstNonEmpty(p.Title, "turn_diff")
	ev.FilePath = filePath
	ev.AddedLines = added
	ev.DeletedLines = deleted
	ev.Text = cleanDiff
	parsed.sink(ev)
}

func handleCodexTokenUsage(raw json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexTokenUsageParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	if p.TokenUsage != nil && p.TokenUsage.ModelContextWindow > 0 {
		state.contextWindow = p.TokenUsage.ModelContextWindow
	}
	if p.TokenUsage != nil && p.TokenUsage.Last != nil && hasCodexUsageCounts(p.TokenUsage.Last) {
		applyCodexBreakdown(p.TokenUsage.Last, state)
		emitCodexUsageUpdated(parsed, state)
		return
	}
	if p.TokenUsage != nil && p.TokenUsage.Total != nil {
		applyCodexBreakdown(p.TokenUsage.Total, state)
		emitCodexUsageUpdated(parsed, state)
		return
	}
	if p.Usage != nil {
		applyCodexBreakdown(p.Usage, state)
		emitCodexUsageUpdated(parsed, state)
		return
	}
	applyCodexBreakdown(&codexTokenBreakdown{
		InputTokens:           p.InputTokens,
		OutputTokens:          p.OutputTokens,
		CachedInputTokens:     p.CachedInputTokens,
		CacheWriteTokens:      p.CacheWriteTokens,
		CacheWriteInputTokens: p.CacheWriteInputTokens,
		CostUSD:               p.CostUSD,
	}, state)
	emitCodexUsageUpdated(parsed, state)
}

func emitCodexUsageUpdated(parsed *parsedTurnRequest, state *codexTurnState) {
	if state.inputTokens+state.outputTokens <= 0 {
		return
	}
	ev := parsed.baseEvent(EventUsageUpdated)
	ev.Model = state.model
	ev.InputTokens = state.inputTokens
	ev.OutputTokens = state.outputTokens
	ev.CacheReadTokens = state.cacheReadTokens
	ev.CacheWriteTokens = state.cacheWriteTokens
	ev.ContextWindow = state.contextWindow
	ev.CostUSD = state.costUSD
	parsed.sink(ev)
}

func hasCodexUsageCounts(b *codexTokenBreakdown) bool {
	return b.InputTokens > 0 || b.OutputTokens > 0 || b.CachedInputTokens > 0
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
	if b.CacheWriteInputTokens > 0 {
		state.cacheWriteTokens = b.CacheWriteInputTokens
	}
	if b.CacheWriteTokens > 0 {
		state.cacheWriteTokens = b.CacheWriteTokens
	}
	if b.CostUSD > 0 {
		state.costUSD = b.CostUSD
	}
}

func handleCodexApprovalRequest(env jsonRPCEnvelope, turn *codexActiveTurn, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexApprovalParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		return
	}
	reqID := firstNonEmpty(p.RequestID, p.ApprovalID, p.ItemID, p.CallID, normalizeRPCID(env.ID))
	turn.recordApproval(reqID, codexPendingApproval{
		rpcID:       env.ID,
		method:      env.Method,
		permissions: p.Permissions,
	})

	kind := firstNonEmpty(p.Kind, defaultCodexApprovalKind(env.Method))
	target := firstNonEmpty(p.Command, strings.Join(p.ParsedCmd, " "), p.Target, p.GrantRoot, p.Cwd, kind)
	scope := firstNonEmpty(p.ImpactScope, p.Reason, p.Cwd)
	if paths := state.fileTargets[p.ItemID]; paths != "" && kind == "file_change" {
		if target != kind && target != paths {
			paths += "\n" + target
		}
		target = paths
		scope = firstNonEmpty(scope, target)
	}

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
	switch method {
	case "item/fileChange/requestApproval", "applyPatchApproval":
		return "file_change"
	case "item/permissions/requestApproval":
		return "permissions"
	default:
		return "command_execution"
	}
}

func handleCodexErrorNotification(raw json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexErrorNotificationParams
	if err := json.Unmarshal(raw, &p); err != nil || p.Error == nil {
		return
	}
	msg := strings.TrimSpace(p.Error.Message)
	extra := strings.TrimSpace(string(p.Error.CodexErrorInfo))
	if msg == "" && extra == "" {
		return
	}
	clean := parsed.scrub(firstNonEmpty(msg, extra))
	if rl := ClassifyRateLimitText(parsed.toolID, clean+" "+parsed.scrub(extra)); rl != nil {
		rl.RawMessage = clean
		state.lastRateLimit = rl
	}
	if p.WillRetry {
		return
	}
	state.lastErrMsg = clean
	ev := parsed.baseEvent(EventError)
	ev.ErrMsg = clean
	parsed.sink(ev)
}

func resolveCodexWireModel(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if strings.EqualFold(trimmed, "auto") || strings.EqualFold(trimmed, "default") {
		return ""
	}
	return trimmed
}

func resolveCodexApprovalPolicy(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "untrusted", "on-request", "never":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "on-request"
	}
}

func resolveCodexSandboxMode(raw string, readOnly bool) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "read-only", "workspace-write", "danger-full-access":
		return strings.ToLower(strings.TrimSpace(raw))
	}
	if readOnly {
		return "read-only"
	}
	return "danger-full-access"
}

func buildCodexTurnInput(prompt string, attachments []string, images ...PromptImage) []codexInputItem {
	items := make([]codexInputItem, 0, 1+len(attachments))
	items = append(items, codexInputItem{Type: "text", Text: prompt})
	for _, raw := range attachments {
		p := strings.TrimSpace(raw)
		if isCodexImageAttachment(p) {
			items = append(items, codexInputItem{Type: "localImage", Path: p})
		}
	}
	for _, img := range images {
		items = append(items, codexInputItem{Type: "image", URL: "data:" + img.MIME + ";base64," + img.Data})
	}
	return items
}

func isCodexImageAttachment(path string) bool {
	if path == "" {
		return false
	}
	switch strings.ToLower(filepath.Ext(path)) {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif":
		return true
	default:
		return false
	}
}

func normalizeCodexApprovalDecision(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "accept", "once", "allow", "approved":
		return "accept"
	case "acceptforsession", "project", "session":
		return "acceptForSession"
	case "cancel", "abort":
		return "cancel"
	default:
		return "decline"
	}
}

func buildCodexApprovalResponsePayload(pending codexPendingApproval, decision string) any {
	normalized := normalizeCodexApprovalDecision(decision)
	if pending.method == "item/permissions/requestApproval" {
		return buildCodexPermissionsPayload(pending.permissions, normalized)
	}
	return map[string]string{"decision": normalized}
}

func buildCodexPermissionsPayload(requested json.RawMessage, normalized string) map[string]any {
	if normalized != "accept" && normalized != "acceptForSession" {
		return map[string]any{"permissions": map[string]any{}, "scope": "turn"}
	}
	scope := "turn"
	if normalized == "acceptForSession" {
		scope = "session"
	}
	perms := any(map[string]any{})
	if len(requested) > 0 {
		perms = requested
	}
	return map[string]any{"permissions": perms, "scope": scope}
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
	if p.Turn != nil && state.images.matches(p.ThreadID, p.Turn.ID) && bytes.Contains(raw, []byte(`"imageGeneration"`)) {
		handleCompletedImages(raw, parsed, state)
	}
	if state.text.Len() == 0 && p.Text != "" {
		state.text.WriteString(parsed.scrub(p.Text))
	}
	status, errMsg, errInfo := extractCodexCompletionStatus(p)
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

	if status == "failed" || errMsg != "" || errInfo != "" {
		cleanErr := parsed.scrub(firstNonEmpty(errMsg, state.lastErrMsg, errInfo, "codex turn failed"))
		errEv := parsed.baseEvent(EventError)
		errEv.ErrMsg = cleanErr
		parsed.sink(errEv)
		if rl := ClassifyRateLimitText(parsed.toolID, cleanErr+" "+parsed.scrub(errInfo)); rl != nil {
			rl.RawMessage = cleanErr
			return rl
		}
		if state.lastRateLimit != nil {
			return state.lastRateLimit
		}
		return errors.New(cleanErr)
	}
	return nil
}

func extractCodexCompletionStatus(p codexTurnCompletedParams) (string, string, string) {
	status := strings.ToLower(strings.TrimSpace(p.Status))
	errMsg := ""
	errInfo := ""
	if p.Error != nil {
		errMsg = p.Error.Message
		errInfo = strings.TrimSpace(string(p.Error.CodexErrorInfo))
	}
	if p.Turn == nil {
		return status, errMsg, errInfo
	}
	if status == "" {
		status = strings.ToLower(strings.TrimSpace(p.Turn.Status))
	}
	if p.Turn.Error == nil {
		return status, errMsg, errInfo
	}
	if errMsg == "" {
		errMsg = p.Turn.Error.Message
	}
	if errInfo == "" {
		errInfo = strings.TrimSpace(string(p.Turn.Error.CodexErrorInfo))
	}
	return status, errMsg, errInfo
}

func (s *codexTurnState) buildResult() TurnResult {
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
