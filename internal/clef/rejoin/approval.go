package rejoin

import "sync"

type Waiters[R any] struct {
	mu      sync.Mutex
	entries map[string]chan R
}

func (w *Waiters[R]) Busy() bool {
	if !w.mu.TryLock() {
		return true
	}
	defer w.mu.Unlock()
	return len(w.entries) != 0
}

func (w *Waiters[R]) Register(approvalID string) chan R {
	ch := make(chan R, 1)
	w.mu.Lock()
	if w.entries == nil {
		w.entries = make(map[string]chan R)
	}
	w.entries[approvalID] = ch
	w.mu.Unlock()
	return ch
}

func (w *Waiters[R]) Remove(approvalID string) {
	w.mu.Lock()
	delete(w.entries, approvalID)
	w.mu.Unlock()
}

func (w *Waiters[R]) Deliver(approvalID string, res R) bool {
	w.mu.Lock()
	ch, ok := w.entries[approvalID]
	if ok {
		delete(w.entries, approvalID)
	}
	w.mu.Unlock()
	if !ok {
		return false
	}
	select {
	case ch <- res:
	default:
	}
	return true
}
