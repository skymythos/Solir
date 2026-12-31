package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
	"log/slog"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

type acpActiveSession struct {
	solirSessionID string
	acpSessionID   string
	worker         *acpWorker
	queue          *agentio.BoundedQueue[acpQueuedItem]

	mu       sync.Mutex
	finished bool
	cancel   context.CancelFunc
	requests map[string]acpPendingRequest
}

type acpToolSummary struct {
	title, kind, command, path string
	verifiedCommand            bool
}

type acpTurnState struct {
	structuredTurn
	startedTools map[string]acpToolSummary
}

func (p *ACPPool) runSession(ctx context.Context, worker *acpWorker, parsed *parsedTurnRequest) (TurnResult, error) {
	meta, err := worker.ensureSession(ctx, parsed)
	if err != nil {
		return TurnResult{}, err
	}
	if meta.prompted && parsed.resumePrompt != "" {
		parsed.prompt = parsed.resumePrompt
	}
	meta, err = worker.configureSessionOptions(ctx, meta, parsed)
	if err != nil {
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
		queue:          agentio.NewBoundedQueue[acpQueuedItem](maxPausedEvents),
		requests:       make(map[string]acpPendingRequest),
	}
	if err := p.registerActiveSession(worker, sess); err != nil {
		return TurnResult{}, err
	}
	defer p.unregisterActiveSession(worker, sess)

	res, err := p.driveACPTurn(ctx, worker, sess, parsed, meta)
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
	meta *acpSessionMeta,
) (TurnResult, error) {
	model := publicOption(meta.currentModel)
	parsed.emitTurnStarted(model)

	if !parsed.pathOnlyImage && len(parsed.images) > 0 && !worker.caps.supportsImagePrompt {
		parsed.sink(parsed.baseEvent(EventImageFallback))
	}
	promptText := formatACPUserPromptWithSystem(parsed, !meta.prompted, worker.caps.supportsAntigravitySystemPrompt)
	promptParams := acpSessionPromptParams{
		SessionID: sess.acpSessionID,
		Prompt:    acpContent(promptText, parsed.images, worker.caps.supportsImagePrompt),
	}
	if err := ctx.Err(); err != nil {
		return TurnResult{}, err
	}
	idKey, err := worker.startPromptCall(promptParams, sess, meta)
	if err != nil {
		parsed.emitError(parsed.scrub(err.Error()))
		return TurnResult{Tier: TierStructured}, fmt.Errorf("acp session/prompt: %w", err)
	}
	defer worker.DeletePending(idKey)

	state := &acpTurnState{
		model:        model,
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
		item, ok, err := sess.queue.Pop(ctx)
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
	if err := worker.Notify(acpMethodSessionCancel, acpSessionHeader{SessionID: acpSessionID}); err != nil {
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
	meta := w.sessionMeta[sess.solirSessionID]
	if p.active[sess.solirSessionID] != nil || meta == nil || meta.acpSessionID != sess.acpSessionID || w.Broken() {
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

func (w *acpWorker) ensureSession(ctx context.Context, parsed *parsedTurnRequest) (*acpSessionMeta, error) {
	existing := w.sessionSnapshot(parsed.sessionID)
	if existing != nil && existing.acpSessionID != "" {
		if existing.account != parsed.threadAccount() || (parsed.thread != nil && existing.prompted && parsed.resumeID() != existing.acpSessionID) {
			return nil, ErrSessionNotActive
		}
		return existing, nil
	}

	return w.openSession(ctx, parsed)
}

func (w *acpWorker) openSession(ctx context.Context, parsed *parsedTurnRequest) (*acpSessionMeta, error) {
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
	raw, err := w.Call(openCtx, method, params)
	if err != nil {
		return nil, fmt.Errorf("acp %s: %w", method, err)
	}
	return w.bindSession(parsed, params, raw)
}

func (w *acpWorker) bindSession(parsed *parsedTurnRequest, params acpSessionNewParams, raw json.RawMessage) (*acpSessionMeta, error) {
	var res acpSessionNewResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, fmt.Errorf("decode ACP session: %w", err)
	}
	resumed := params.SessionID
	if resumed != "" {
		if res.SessionID != "" && res.SessionID != resumed {
			return nil, ErrSessionNotActive
		}
		res.SessionID = resumed
	}
	meta := parseACPNewSessionMeta(res, parsed)
	if params.Model != "" && !meta.hasModels && meta.configOptionsByID["model"].ID == "" {
		meta.legacyModel, meta.currentModel = params.Model, params.Model
	}
	meta.generation = w.NextID()
	meta.account = parsed.threadAccount()
	meta.prompted = resumed != ""
	if meta.acpSessionID == "" {
		return nil, errors.New("acp session/new returned empty sessionId")
	}

	w.routeMu.Lock()
	for sid, bound := range w.sessionMeta {
		if sid != parsed.sessionID && bound.acpSessionID == meta.acpSessionID {
			w.routeMu.Unlock()
			return nil, errors.New("ACP session already bound")
		}
	}
	w.sessionMeta[parsed.sessionID] = meta
	w.routeMu.Unlock()
	return meta, nil
}

func (w *acpWorker) closeSession(id string) {
	if !w.caps.supportsCloseSession || w.Broken() {
		return
	}
	ctx, cancel := acpCloseBudget.bind(context.Background())
	defer cancel()
	if _, err := w.Call(ctx, acpMethodSessionClose, acpSessionHeader{SessionID: id}); err != nil {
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
