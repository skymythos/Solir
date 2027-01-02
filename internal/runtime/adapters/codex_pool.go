package adapters

import (
	"context"
	"errors"
	"maps"
	"slices"
	"time"
)

type codexWorkerSlot struct {
	ready chan struct{}
	err   error
}

func (a *CodexAppServerAdapter) acquireWorker(ctx context.Context, parsed *parsedTurnRequest) (*codexWorker, error) {
	return a.acquireWorkerLeased(ctx, parsed, false)
}

func (a *CodexAppServerAdapter) acquireWorkerForTurn(ctx context.Context, parsed *parsedTurnRequest) (*codexWorker, error) {
	return a.acquireWorkerLeased(ctx, parsed, true)
}

func (a *CodexAppServerAdapter) acquireWorkerLeased(
	ctx context.Context,
	parsed *parsedTurnRequest,
	lease bool,
) (*codexWorker, error) {
	key := codexWorkerKey{
		binaryPath:   parsed.binaryPath,
		workDir:      parsed.poolScopeDir(),
		isolationKey: parsed.workerIsolationKey,
		readOnly:     parsed.execSpecBase.ReadOnlyWorkDir,
		allowDirect:  parsed.execSpecBase.AllowDirect,
	}
	for {
		w, slot, dead, err := a.tryGrabOrStartCodexSlot(key, lease)
		if dead != nil {
			dead.shutdown(errors.New("codex worker replaced"))
		}
		if err != nil {
			return nil, err
		}
		if w != nil {
			return w, nil
		}
		if slot != nil {
			if err := awaitCodexWorkerSlot(ctx, slot); err != nil {
				return nil, err
			}
			continue
		}
		return a.finishSpawningCodexSlot(ctx, key, parsed, lease)
	}
}

func (a *CodexAppServerAdapter) tryGrabOrStartCodexSlot(
	key codexWorkerKey,
	lease bool,
) (*codexWorker, *codexWorkerSlot, *codexWorker, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed {
		return nil, nil, nil, ErrAdapterClosed
	}
	var dead *codexWorker
	if existing := a.workers[key]; existing != nil {
		if !existing.Broken() {
			if lease {
				existing.stopIdleTimer()
				existing.activeTurns.Add(1)
			}
			return existing, nil, nil, nil
		}
		existing.stopIdleTimer()
		delete(a.workers, key)
		dead = existing
	}
	if inflight := a.starting[key]; inflight != nil {
		return nil, inflight, dead, nil
	}
	a.starting[key] = &codexWorkerSlot{ready: make(chan struct{})}
	return nil, nil, dead, nil
}

func awaitCodexWorkerSlot(ctx context.Context, slot *codexWorkerSlot) error {
	select {
	case <-slot.ready:
		return slot.err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (a *CodexAppServerAdapter) finishSpawningCodexSlot(
	ctx context.Context,
	key codexWorkerKey,
	parsed *parsedTurnRequest,
	lease bool,
) (*codexWorker, error) {
	w, err := a.spawnCodexWorker(ctx, key, parsed)

	a.mu.Lock()
	slot := a.starting[key]
	delete(a.starting, key)
	if err == nil && a.closed {
		err = ErrAdapterClosed
	}
	if err == nil {
		w.lastUsed.Store(time.Now().UnixNano())
		if lease {
			w.activeTurns.Add(1)
		}
		a.workers[key] = w
	}
	if slot != nil {
		slot.err = err
		close(slot.ready)
	}
	a.mu.Unlock()

	if err != nil {
		if w != nil {
			w.shutdown(err)
		}
		return nil, err
	}
	return w, nil
}

func (a *CodexAppServerAdapter) releaseWorkerTurn(w *codexWorker, ephemeral bool) {
	if ephemeral {
		w.ephemeral.Store(true)
	}
	var victims []*codexWorker
	a.mu.Lock()
	w.lastUsed.Store(time.Now().UnixNano())
	remaining := w.activeTurns.Add(-1)
	owned := a.workers[w.key] == w
	if remaining == 0 && owned && w.ephemeral.Load() {
		w.stopIdleTimer()
		delete(a.workers, w.key)
		maps.DeleteFunc(a.models, func(_ string, s *codexModelSession) bool { return s.worker == w })
		victims = append(victims, w)
	}
	if remaining == 0 && owned && !w.ephemeral.Load() {
		if a.idleTTL == 0 {
			w.stopIdleTimer()
			delete(a.workers, w.key)
			maps.DeleteFunc(a.models, func(_ string, s *codexModelSession) bool { return s.worker == w })
			victims = append(victims, w)
		} else {
			w.idleTimer = scheduleIdleTimer(a.idleTTL, func() { a.RetireIdle(-1) })
		}
	}
	victims = append(victims, a.collectLRUVictimsLocked()...)
	a.mu.Unlock()

	for _, victim := range victims {
		victim.shutdown(errors.New("codex worker retired"))
	}
}

func (a *CodexAppServerAdapter) collectLRUVictimsLocked() []*codexWorker {
	if a.maxIdle < 0 {
		return nil
	}
	var idle []*codexWorker
	for _, w := range a.workers {
		if w != nil && !w.Broken() && w.activeTurns.Load() == 0 {
			idle = append(idle, w)
		}
	}
	if len(idle) <= a.maxIdle {
		return nil
	}
	slices.SortFunc(idle, func(x, y *codexWorker) int {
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
	evictCount := len(idle) - a.maxIdle
	victims := idle[:evictCount]
	for _, w := range victims {
		w.stopIdleTimer()
		delete(a.workers, w.key)
		maps.DeleteFunc(a.models, func(_ string, s *codexModelSession) bool { return s.worker == w })
	}
	return victims
}

func (a *CodexAppServerAdapter) RetireIdle(maxIdle time.Duration) int {
	if maxIdle < 0 {
		maxIdle = a.idleTTL
	}
	now := time.Now()
	a.mu.Lock()
	var victims []*codexWorker
	for key, w := range a.workers {
		if w.shouldRetireIdle(now, maxIdle) {
			w.stopIdleTimer()
			delete(a.workers, key)
			maps.DeleteFunc(a.models, func(_ string, s *codexModelSession) bool { return s.worker == w })
			victims = append(victims, w)
		}
	}
	a.mu.Unlock()

	for _, w := range victims {
		w.shutdown(errors.New("codex worker retired idle"))
	}
	return len(victims)
}

func (w *codexWorker) stopIdleTimer() {
	if w.idleTimer != nil {
		w.idleTimer.Stop()
		w.idleTimer = nil
	}
}

func (w *codexWorker) shouldRetireIdle(now time.Time, maxIdle time.Duration) bool {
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
