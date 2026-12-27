package adapters

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	maxPausedEvents    = 256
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
	binary       string
	account      string
	patch        string
}

type acpWorkerSlot struct {
	ready  chan struct{}
	worker *acpWorker
	err    error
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
	case "qwen":
		return []string{"--acp"}
	case "grok":
		return []string{"agent", "stdio"}
	case "dsh":
		return []string{"--profile", "acp"}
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
	if err != nil {
		return TurnResult{}, err
	}
	caps := p.ToolCapabilities(parsed.toolID)
	if caps.InteractiveApps == Native {
		parsed.apps = p
	}
	if caps.Plan != Native && strings.EqualFold(parsed.collaborationMode, "plan") {
		return TurnResult{}, ErrSessionConfiguration
	}
	p.RetireIdle(-1)
	worker, err := p.acquireWorker(ctx, &parsed)
	if err != nil {
		return TurnResult{}, err
	}
	defer p.releaseTurn(worker)
	p.dropSessionExcept(parsed.sessionID, worker)

	worker.registerScrubber(parsed.sessionID, parsed.scrub)
	defer worker.unregisterScrubber(parsed.sessionID)

	return p.runSession(ctx, worker, &parsed)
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
	if sess == nil || !sess.finish() {
		return ErrSessionNotActive
	}
	sess.cancel()
	return nil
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
			if active := w.routes[acpID]; active != nil && active.finish() {
				active.cancel()
			}
			delete(w.routes, acpID)
		}
		w.routeMu.Unlock()
		if !ok {
			continue
		}
		w.closeSession(acpID)
		p.retireIfEmpty(w)
	}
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
		binary:       parsed.binaryPath,
		account:      parsed.threadAccount(),
	}
	if parsed.toolID == "dsh" {
		if err := validateDSHLaunch(parsed); err != nil {
			return nil, err
		}
		if len(parsed.extraArgs) > 0 {
			key.patch = parsed.extraArgs[1]
		}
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
			existing.stopIdleTimer()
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

func (p *ACPPool) detachWorker(w *acpWorker) {
	p.mu.Lock()
	defer p.mu.Unlock()
	w.stopIdleTimer()
	if p.workers[w.key] == w {
		delete(p.workers, w.key)
	}
}
