package rejoin

import (
	"context"
	"log/slog"
	"sync"
)

type Work struct {
	mu     sync.Mutex
	active int
	sealed bool
	group  sync.WaitGroup
}

func (w *Work) Begin() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.sealed {
		return false
	}
	w.active++
	return true
}

func (w *Work) End() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.active--
}

func (w *Work) Go(fn func()) {
	if !w.Begin() {
		slog.Debug("background work rejected during runtime replacement")
		return
	}
	w.group.Go(func() {
		defer w.End()
		fn()
	})
}

func (w *Work) Wait() {
	w.group.Wait()
}

func (w *Work) TryDrain(busy func() bool) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.sealed {
		return true
	}
	if w.active != 0 || busy() {
		return false
	}
	w.sealed = true
	return true
}

func (w *Work) SpawnBounded(ctx context.Context, wg *sync.WaitGroup, sem chan struct{}, fn func()) bool {
	if !w.Begin() {
		return false
	}
	select {
	case sem <- struct{}{}:
	case <-ctx.Done():
		w.End()
		return true
	}
	wg.Go(func() {
		defer w.End()
		defer func() { <-sem }()
		fn()
	})
	return true
}
