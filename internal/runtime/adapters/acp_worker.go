package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type acpPromptDelivery struct {
	queue *boundedQueue[acpQueuedItem]
}

func (d acpPromptDelivery) resolve(rep rpcReply) {
	d.queue.push(acpQueuedItem{isPromptDone: true, promptReply: rep}, true)
}

func (d acpPromptDelivery) fail(err error) {
	d.queue.closeWithErr(err)
}

type acpQueuedItem struct {
	env          jsonRPCEnvelope
	isPromptDone bool
	promptReply  rpcReply
}

type acpWorker struct {
	*rpcWorker
	key  acpPoolKey
	caps acpServerCaps

	scrubMu   sync.RWMutex
	scrubbers map[string]func(string) string

	routeMu     sync.RWMutex
	solirToACP  map[string]string
	sessionMeta map[string]*acpSessionMeta
	routes      map[string]*acpActiveSession

	idleTimer   *time.Timer
	activeTurns atomic.Int32
	lastUsed    atomic.Int64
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
	client, stdout, stderr, err := startRPCWorker(p.driver, parsed.execSpec(args), "acp worker "+key.toolID)
	if err != nil {
		return nil, err
	}
	w := &acpWorker{
		rpcWorker:   client,
		key:         key,
		scrubbers:   map[string]func(string) string{parsed.sessionID: parsed.scrub},
		solirToACP:  make(map[string]string),
		sessionMeta: make(map[string]*acpSessionMeta),
		routes:      make(map[string]*acpActiveSession),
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

func (w *acpWorker) initialize(ctx context.Context) error {
	initCtx, cancel := acpInitBudget.bind(ctx)
	defer cancel()
	raw, err := w.call(initCtx, acpMethodInitialize, acpInitParams{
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

func (w *acpWorker) startPromptCall(params acpSessionPromptParams, queue *boundedQueue[acpQueuedItem]) (string, error) {
	return w.sendRequest(w.seq.Add(1), acpMethodSessionPrompt, params, acpPromptDelivery{queue: queue})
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
	w.dispatchRPC([]byte(line), w.routeSessionEvent)
}

func (w *acpWorker) routeSessionEvent(env jsonRPCEnvelope) {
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
		env = jsonRPCEnvelope{Method: acpMethodSolirCapabilities}
	}
	w.routeMu.RLock()
	sess := w.routes[acpSessionID]
	w.routeMu.RUnlock()
	if sess == nil {
		w.rejectReverseRequest(env.ID)
		return
	}
	priority := isACPPriorityMethod(env.Method)
	sess.queue.push(acpQueuedItem{env: env}, priority)
}

func (w *acpWorker) failAll(err error) {
	w.failPending(err)

	w.routeMu.RLock()
	for _, sess := range w.routes {
		sess.queue.closeWithErr(err)
	}
	w.routeMu.RUnlock()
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

func (w *acpWorker) stopIdleTimer() {
	if w.idleTimer != nil {
		w.idleTimer.Stop()
		w.idleTimer = nil
	}
}

func (p *ACPPool) releaseTurn(w *acpWorker) {
	p.mu.Lock()
	w.lastUsed.Store(time.Now().UnixNano())
	if w.activeTurns.Add(-1) == 0 && p.workers[w.key] == w {
		w.idleTimer = time.AfterFunc(p.idleTTL, func() { p.RetireIdle(-1) })
	}
	p.mu.Unlock()
	p.retireIfEmpty(w)
}

func (p *ACPPool) retireIfEmpty(w *acpWorker) {
	p.mu.Lock()
	w.routeMu.RLock()
	empty := p.workers[w.key] == w && w.activeTurns.Load() == 0 && len(w.solirToACP) == 0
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
