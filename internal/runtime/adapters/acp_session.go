package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

type acpActiveSession struct {
	solirSessionID string
	acpSessionID   string
	worker         *acpWorker
	queue          *boundedQueue[acpQueuedItem]

	mu       sync.Mutex
	finished bool
	cancel   context.CancelFunc
	requests map[string]acpPendingRequest
}

type acpToolSummary struct {
	title, kind, command, path string
}

type acpTurnState struct {
	structuredTurn
	startedTools map[string]acpToolSummary
}

func (p *ACPPool) runSession(ctx context.Context, worker *acpWorker, parsed *parsedTurnRequest) (TurnResult, error) {
	meta, isNew, err := worker.ensureSession(ctx, parsed)
	if err != nil {
		return TurnResult{}, err
	}
	if !isNew && parsed.resumePrompt != "" {
		parsed.prompt = parsed.resumePrompt
	}
	if err := worker.configureSessionOptions(ctx, meta, parsed); err != nil {
		p.DropSession(parsed.sessionID)
		return TurnResult{}, fmt.Errorf("%w: %w", ErrSessionConfiguration, err)
	}
	parsed.sink(parsed.baseEvent(EventCapabilitiesChanged))

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	sess := &acpActiveSession{
		cancel:         cancel,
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

	res, err := p.driveACPTurn(ctx, worker, sess, parsed, isNew)
	sess.finish()
	if err != nil || ctx.Err() != nil {
		p.DropSession(parsed.sessionID)
		return res, errors.Join(err, ctx.Err())
	}
	if !worker.markPrompted(parsed.sessionID, meta) {
		return TurnResult{}, ErrSessionNotActive
	}
	res.Thread = parsed.completedThread(meta.acpSessionID, parsed.runID)
	return res, nil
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
	if err := ctx.Err(); err != nil {
		return TurnResult{}, err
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
		startedTools: make(map[string]acpToolSummary),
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
		if ctx.Err() != nil || (item.isPromptDone && !sess.finish()) {
			sendBestEffortACPCancel(worker, sess.acpSessionID)
			if ctx.Err() != nil {
				return state.buildResult(), ctx.Err()
			}
			return state.buildResult(), context.Canceled
		}
		if err != nil {
			if rl := parsed.reportWorkerError(err); rl != nil {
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
	if err := worker.notify(acpMethodSessionCancel, acpSessionCancelParams{SessionID: acpSessionID}); err != nil {
		return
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
		MCPServers: mcpwire.ForACP(parsed.mcpServers, parsed.env),
	}
	if !usesStandardACPOptions(parsed.toolID) && !isAutoOrEmptyModel(parsed.model) {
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

	method := acpMethodSessionNew
	if id := parsed.resumeID(); id != "" && w.caps.restoreMethod != "" {
		method = w.caps.restoreMethod
		params.SessionID = id
		params.Model = ""
	}
	openCtx, cancel := acpOpenBudget.bind(ctx)
	defer cancel()
	raw, err := w.call(openCtx, method, params)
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
	meta := parseACPNewSessionMeta(res, parsed)
	meta.generation = w.seq.Add(1)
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

func (w *acpWorker) closeSession(id string) {
	if !w.caps.supportsCloseSession || w.broken.Load() {
		return
	}
	ctx, cancel := acpCloseBudget.bind(context.Background())
	defer cancel()
	if _, err := w.call(ctx, acpMethodSessionClose, acpSessionCancelParams{SessionID: id}); err != nil {
		slog.Debug("ACP session close did not complete", "tool", w.key.toolID)
	}
}

func (s *acpActiveSession) finish() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.finished {
		return false
	}
	s.finished = true
	clear(s.requests)
	return true
}
