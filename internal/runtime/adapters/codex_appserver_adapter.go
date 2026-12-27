package adapters

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	maxCodexQueuedEvents = 256
	maxCodexLineBytes    = 16 << 20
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
	_, err := turn.worker.call(ctx, codexTurnSteer, codexTurnSteerParams{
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
	_, err := turn.worker.call(ctx, codexTurnInterrupt, codexTurnInterruptParams{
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
	compactCtx, cancel := codexControlBudget.bind(ctx)
	defer cancel()
	_, err := worker.call(compactCtx, codexThreadCompactStart, map[string]string{"threadId": threadID})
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
