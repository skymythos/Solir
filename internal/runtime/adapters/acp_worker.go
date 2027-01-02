package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

type acpPromptDelivery struct {
	queue *agentio.BoundedQueue[acpQueuedItem]
}

func (d acpPromptDelivery) Resolve(rep agentio.Reply) {
	d.queue.Push(acpQueuedItem{isPromptDone: true, promptReply: rep}, true)
}

func (d acpPromptDelivery) Fail(err error) {
	d.queue.CloseWithErr(err)
}

type acpQueuedItem struct {
	env          agentio.Envelope
	isPromptDone bool
	promptReply  agentio.Reply
}

type acpWorker struct {
	*agentio.Client
	key  acpPoolKey
	caps acpServerCaps

	scrubMu   sync.RWMutex
	scrubbers map[string]func(string) string

	routeMu     sync.RWMutex
	sessionMeta map[string]*acpSessionMeta
	routes      map[string]*acpActiveSession

	idleTimer   *time.Timer
	activeTurns atomic.Int32
	lastUsed    atomic.Int64
	ephemeral   atomic.Bool
	retireOnce  sync.Once
	onRetire    func(*acpWorker)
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
	switch key.toolID {
	case "agy":
		args = append(args, mapACPAgyAddDirs(parsed.workDir, parsed.attachments)...)
	case "dsh":
		args = append(args, parsed.extraArgs...)
	}
	client, stdout, stderr, err := agentio.StartClient(p.driver, parsed.execSpec(args), "acp worker "+key.toolID)
	if err != nil {
		return nil, err
	}
	w := &acpWorker{
		Client:      client,
		key:         key,
		scrubbers:   map[string]func(string) string{parsed.sessionID: parsed.scrub},
		sessionMeta: make(map[string]*acpSessionMeta),
		routes:      make(map[string]*acpActiveSession),
		onRetire:    p.detachWorker,
	}
	w.lastUsed.Store(time.Now().UnixNano())
	go w.ReadStderr(stderr, w.combinedScrubber)
	go w.readLoop(stdout)

	if err := w.initialize(ctx); err != nil {
		w.retire(err)
		return nil, err
	}
	return w, nil
}

func (w *acpWorker) initialize(ctx context.Context) error {
	initCtx, cancel := acpInitBudget.bind(ctx)
	defer cancel()
	raw, err := w.Call(initCtx, acpMethodInitialize, acpInitParams{
		ProtocolVersion: acpProtocolVersion,
		ClientCapabilities: acpClientCaps{
			Elicitation: acpElicitationCapabilities{Form: struct{}{}},
			FS:          acpFSCaps{ReadTextFile: false, WriteTextFile: false},
			Terminal:    false,
		},
		ClientInfo: agentio.ClientInfo{Name: "solir", Version: "1.0.0"},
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

func (w *acpWorker) sessionSnapshot(id string) *acpSessionMeta {
	w.routeMu.RLock()
	defer w.routeMu.RUnlock()
	return w.sessionMeta[id]
}

func (w *acpWorker) startPromptCall(params acpSessionPromptParams, sess *acpActiveSession, meta *acpSessionMeta) (string, error) {
	if !w.sessionSnapshot(sess.solirSessionID).sameSelection(meta) {
		return "", ErrSessionConfiguration
	}
	return w.SendRequest(w.NextID(), acpMethodSessionPrompt, params, acpPromptDelivery{queue: sess.queue})
}

func (w *acpWorker) readLoop(stdout io.ReadCloser) {
	scanErr := agentio.ScanJSONObjects(stdout, agentio.MaxScanLineBytes, w.dispatchLine)
	w.failAll(w.AwaitExit(scanErr))
	w.triggerShutdown()
	w.Finish()
}

func (w *acpWorker) dispatchLine(line string) {
	w.DispatchRPC([]byte(line), w.routeSessionEvent)
}

func (w *acpWorker) routeSessionEvent(env agentio.Envelope) {
	if w.key.toolID == "grok" {
		var ok bool
		env, ok = unwrapGrokRequest(env)
		if !ok {
			w.rejectReverseRequest(env.ID)
			return
		}
	}
	acpSessionID := extractACPSessionID(env.Params)
	if acpSessionID == "" {
		w.rejectReverseRequest(env.ID)
		return
	}
	if env.Method == acpMethodSessionUpdate && w.applySessionUpdate(acpSessionID, env.Params) {
		env = agentio.Envelope{Method: acpMethodSolirCapabilities}
	}
	w.routeMu.RLock()
	sess := w.routes[acpSessionID]
	w.routeMu.RUnlock()
	if sess == nil {
		w.rejectReverseRequest(env.ID)
		return
	}
	priority := isACPPriorityMethod(env.Method)
	sess.queue.Push(acpQueuedItem{env: env}, priority)
}

func (w *acpWorker) failAll(err error) {
	w.FailPending(err)

	w.routeMu.RLock()
	for _, sess := range w.routes {
		sess.queue.CloseWithErr(err)
	}
	w.routeMu.RUnlock()
}

func (w *acpWorker) triggerShutdown() {
	w.retireOnce.Do(func() {
		w.Stop()
		if w.onRetire != nil {
			w.onRetire(w)
		}
	})
}

func (w *acpWorker) retire(reason error) {
	w.triggerShutdown()
	<-w.Done()
	w.failAll(reason)
}

func (w *acpWorker) stopIdleTimer() {
	if w.idleTimer != nil {
		w.idleTimer.Stop()
		w.idleTimer = nil
	}
}

func (p *ACPPool) releaseTurn(w *acpWorker, ephemeral bool) {
	if ephemeral {
		w.ephemeral.Store(true)
	}
	var victims []*acpWorker
	p.mu.Lock()
	w.lastUsed.Store(time.Now().UnixNano())
	remaining := w.activeTurns.Add(-1)
	owned := p.workers[w.key] == w
	if remaining == 0 && owned && w.ephemeral.Load() {
		w.stopIdleTimer()
		delete(p.workers, w.key)
		victims = append(victims, w)
	}
	if remaining == 0 && owned && !w.ephemeral.Load() {
		w.idleTimer = scheduleIdleTimer(p.idleTTL, func() { p.RetireIdle(-1) })
	}
	victims = append(victims, p.collectLRUVictimsLocked()...)
	p.mu.Unlock()
	for _, victim := range victims {
		victim.retire(errors.New("acp worker retired"))
	}
	p.retireIfEmpty(w)
}

func (p *ACPPool) collectLRUVictimsLocked() []*acpWorker {
	if p.maxIdle < 0 {
		return nil
	}
	var idle []*acpWorker
	for _, w := range p.workers {
		if w != nil && !w.Broken() && w.activeTurns.Load() == 0 {
			idle = append(idle, w)
		}
	}
	if len(idle) <= p.maxIdle {
		return nil
	}
	slices.SortFunc(idle, func(x, y *acpWorker) int {
		lx := x.lastUsed.Load()
		ly := y.lastUsed.Load()
		if lx < ly {
			return -1
		}
		if lx > ly {
			return 1
		}
		return 0
	})
	victims := idle[:len(idle)-p.maxIdle]
	for _, w := range victims {
		w.stopIdleTimer()
		delete(p.workers, w.key)
	}
	return victims
}

func (p *ACPPool) retireIfEmpty(w *acpWorker) {
	p.mu.Lock()
	w.routeMu.RLock()
	empty := p.workers[w.key] == w && w.activeTurns.Load() == 0 && len(w.sessionMeta) == 0
	w.routeMu.RUnlock()
	if empty {
		delete(p.workers, w.key)
	}
	p.mu.Unlock()
	if empty {
		w.retire(ErrSessionNotActive)
	}
}

func (w *acpWorker) shouldRetireIdle(now time.Time, maxIdle time.Duration) bool {
	if w.Broken() {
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
