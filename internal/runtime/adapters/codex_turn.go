package adapters

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

type codexPendingApproval struct {
	rpcID       json.RawMessage
	method      string
	permissions json.RawMessage
}

type codexQueuedEvent struct {
	turnID   string
	envelope agentio.Envelope
	rawImage *codexItemParams
}

type codexActiveTurn struct {
	sessionID string
	threadID  string
	worker    *codexWorker
	queue     *agentio.BoundedQueue[codexQueuedEvent]

	mu         sync.Mutex
	turnID     string
	approvals  map[string]codexPendingApproval
	userInputs map[string]json.RawMessage
}

type codexItemState struct {
	started      time.Time
	phase        string
	streamed     bool
	fileTargets  string
	verifiedPath string
}

type codexTurnState struct {
	mcp mcpwire.CodexCalls
	structuredTurn
	images            codexTurnImages
	items             map[string]*codexItemState
	lastMessageItemID string
	lastErrMsg        string
	lastRateLimit     *RateLimitError
}

func (a *CodexAppServerAdapter) driveCodexTurn(
	ctx context.Context,
	worker *codexWorker,
	turn *codexActiveTurn,
	parsed *parsedTurnRequest,
) (TurnResult, error) {
	wireModel, effort, err := worker.turnSelection(ctx, parsed)
	if err != nil {
		return TurnResult{}, err
	}
	resetMode := parsed.codex.plan || wireModel != "" && effort == "" && parsed.codex.catalog != nil
	startParams := codexTurnStartParams{
		binding:           parsed.codex,
		SandboxPolicy:     worker.turnSandbox(parsed),
		ThreadID:          turn.threadID,
		Input:             buildCodexTurnInput(parsed.prompt, parsed.attachments, parsed.images...),
		Model:             wireModel,
		Effort:            effort,
		CollaborationMode: buildCodexCollaborationMode(parsed.collaborationMode, wireModel, effort, resetMode),
	}
	rawResp, err := worker.Call(ctx, codexTurnStart, startParams)
	if err != nil {
		if rl := parsed.reportWorkerError(err); rl != nil {
			return TurnResult{Tier: TierStructured}, rl
		}
		return TurnResult{Tier: TierStructured}, fmt.Errorf("codex turn/start: %w", err)
	}
	turn.setTurnID(parseCodexTurnID(rawResp))
	a.confirmCodexSelection(turn, parsed)

	parsed.emitTurnStarted(wireModel)

	parsed.readApp = appReader(ctx, worker, turn.threadID)
	state := &codexTurnState{model: wireModel, images: newCodexTurnImages(ctx, worker.Call, turn.threadID, turn.getTurnID())}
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
		event, ok, err := turn.queue.Pop(ctx)
		if err != nil {
			if ctx.Err() != nil {
				sendBestEffortCodexInterrupt(worker, turn)
			}
			if rl := parsed.reportWorkerError(err); rl != nil {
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
	cancelCtx, cancel := codexCancelBudget.bind(context.Background())
	defer cancel()
	_, err := worker.Call(cancelCtx, codexTurnInterrupt, codexTurnInterruptParams{
		ThreadID: turn.threadID,
		TurnID:   turn.getTurnID(),
	})
	if err != nil {
		return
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
	pending.rpcID = append(json.RawMessage(nil), pending.rpcID...)
	pending.permissions = append(json.RawMessage(nil), pending.permissions...)
	t.approvals[requestID] = pending
	t.mu.Unlock()
}

func (t *codexActiveTurn) popApproval(requestID string) (codexPendingApproval, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	item, ok := t.approvals[requestID]
	delete(t.approvals, requestID)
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
	delete(t.userInputs, requestID)
	return rpcID, ok
}
