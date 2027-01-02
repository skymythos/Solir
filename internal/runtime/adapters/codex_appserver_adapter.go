package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

const (
	maxCodexQueuedEvents = 256
	maxCodexLineBytes    = 16 << 20
)

type CodexAppServerAdapter struct {
	EmbeddedApps
	ImageResults

	driver  agentio.Driver
	idleTTL time.Duration
	maxIdle int

	mu       sync.Mutex
	closed   bool
	workers  map[codexWorkerKey]*codexWorker
	starting map[codexWorkerKey]*codexWorkerSlot
	active   map[string]*codexActiveTurn
	models   map[string]*codexModelSession
}

type codexWorkerKey struct {
	binaryPath   string
	workDir      string
	isolationKey string
	readOnly     bool
	allowDirect  bool
}

func NewCodexAppServerAdapter(driver agentio.Driver) *CodexAppServerAdapter {
	return &CodexAppServerAdapter{
		driver:   driver,
		idleTTL:  codexDefaultIdleTTL,
		maxIdle:  codexDefaultMaxIdle,
		workers:  make(map[codexWorkerKey]*codexWorker),
		starting: make(map[codexWorkerKey]*codexWorkerSlot),
		active:   make(map[string]*codexActiveTurn),
		models:   make(map[string]*codexModelSession),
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
	a.RetireIdle(-1)
	worker, err := a.acquireWorkerForTurn(ctx, &parsed)
	if err != nil {
		return TurnResult{}, err
	}
	defer a.releaseWorkerTurn(worker, parsed.ephemeralWorker)
	worker.setScrub(parsed.scrub)

	if err := a.prepareCodexSession(ctx, worker, &parsed, req.NativeCodexModels()); err != nil {
		parsed.sink(parsed.baseEvent(EventCapabilitiesChanged))
		return TurnResult{}, err
	}
	threadID, err := worker.ensureThread(ctx, &parsed)
	if err != nil {
		return TurnResult{}, err
	}

	turn := &codexActiveTurn{
		sessionID:  parsed.sessionID,
		threadID:   threadID,
		worker:     worker,
		queue:      agentio.NewBoundedQueue[codexQueuedEvent](maxCodexQueuedEvents),
		approvals:  make(map[string]codexPendingApproval),
		userInputs: make(map[string]json.RawMessage),
	}
	if err := a.registerActiveTurn(worker, turn); err != nil {
		return TurnResult{}, err
	}
	defer a.unregisterActiveTurn(worker, turn)

	res, err := a.driveCodexTurn(ctx, worker, turn, &parsed)
	if errors.Is(err, ErrSessionConfiguration) {
		parsed.sink(parsed.baseEvent(EventCapabilitiesChanged))
	}
	turnID := turn.getTurnID()
	if err != nil || turnID == "" {
		return res, err
	}
	res.Thread = parsed.completedThread(threadID, turnID)
	res.Predict = worker.predictor(&parsed, threadID, turnID)
	return res, nil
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
	ctx, cancel := codexControlBudget.bind(context.Background())
	defer cancel()
	_, err := turn.worker.Call(ctx, codexTurnSteer, codexTurnSteerParams{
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
	ctx, cancel := codexControlBudget.bind(context.Background())
	defer cancel()
	_, err := turn.worker.Call(ctx, codexTurnInterrupt, codexTurnInterruptParams{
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
	return turn.worker.Respond(pending.rpcID, buildCodexApprovalResponsePayload(pending, decision), nil)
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
	return turn.worker.Respond(rpcID, buildCodexUserInputResponsePayload(answers), nil)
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
	compactCtx, cancel := codexControlBudget.bind(ctx)
	defer cancel()
	_, err := worker.Call(compactCtx, codexThreadCompactStart, map[string]string{"threadId": threadID})
	return err
}

func (a *CodexAppServerAdapter) lookupThreadWorker(sessionID string) (*codexWorker, string) {
	a.mu.Lock()
	workers := slices.Collect(maps.Values(a.workers))
	a.mu.Unlock()
	for _, w := range workers {
		w.stateMu.Lock()
		tid := w.threads[sessionID]
		w.stateMu.Unlock()
		if tid != "" && !w.Broken() {
			return w, tid
		}
	}
	return nil, ""
}

func (a *CodexAppServerAdapter) HasThread(sessionID string) bool {
	_, id := a.lookupThreadWorker(strings.TrimSpace(sessionID))
	return id != ""
}

func (a *CodexAppServerAdapter) HasResidentWorker(toolID string) bool {
	if !a.SupportsTool(toolID) {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed {
		return false
	}
	for _, w := range a.workers {
		if w != nil && !w.Broken() {
			return true
		}
	}
	return len(a.starting) > 0
}

func (a *CodexAppServerAdapter) DropSession(sessionID string) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return
	}
	a.mu.Lock()
	delete(a.models, sid)
	workers := slices.Collect(maps.Values(a.workers))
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
	workers := slices.Collect(maps.Values(a.workers))
	for _, w := range workers {
		w.stopIdleTimer()
	}
	clear(a.workers)
	clear(a.active)
	clear(a.models)
	a.mu.Unlock()

	for _, w := range workers {
		w.shutdown(ErrAdapterClosed)
	}
	return nil
}
