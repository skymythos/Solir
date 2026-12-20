package supervisor

import (
	"context"
	"errors"
	"sync"
)

// ErrSessionClosed is returned when a task is submitted to or awaiting a stopped/closed session loop.
var ErrSessionClosed = errors.New("session loop closed")

type sessionTask struct {
	ctx  context.Context
	fn   func(context.Context) error
	done chan error
}

type sessionWorker struct {
	ctx     context.Context
	pending []sessionTask
	cancel  context.CancelFunc
	done    chan struct{}
}

// SessionLoop serializes state-mutating operations per sessionID on a dedicated goroutine,
// eliminating cross-subsystem lock contention across concurrent sessions.
type SessionLoop struct {
	mu      sync.Mutex
	closed  bool
	workers map[string]*sessionWorker
	wg      sync.WaitGroup
}

// NewSessionLoop creates a per-session serialized execution coordinator.
func NewSessionLoop() *SessionLoop {
	return &SessionLoop{
		workers: make(map[string]*sessionWorker),
	}
}

func (l *SessionLoop) Enqueue(ctx context.Context, sessionID string, fn func(context.Context) error) (<-chan error, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return nil, ErrSessionClosed
	}
	w := l.workers[sessionID]
	if w == nil {
		workerCtx, cancel := context.WithCancel(context.Background())
		w = &sessionWorker{ctx: workerCtx, cancel: cancel, done: make(chan struct{})}
		l.workers[sessionID] = w
		l.wg.Go(func() { l.runSessionWorker(sessionID, w) })
	}
	if w.ctx.Err() != nil {
		return nil, ErrSessionClosed
	}
	result := make(chan error, 1)
	w.pending = append(w.pending, sessionTask{ctx: ctx, fn: fn, done: result})
	return result, nil
}

func (l *SessionLoop) Submit(ctx context.Context, sessionID string, fn func(context.Context) error) error {
	done, err := l.Enqueue(ctx, sessionID, fn)
	if err != nil {
		return err
	}
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (l *SessionLoop) StopSession(sessionID string) {
	l.mu.Lock()
	w := l.workers[sessionID]
	if w != nil {
		w.cancel()
	}
	l.mu.Unlock()
	if w != nil {
		<-w.done
	}
}

func (l *SessionLoop) Close() {
	l.mu.Lock()
	l.closed = true
	for _, w := range l.workers {
		w.cancel()
	}
	l.mu.Unlock()
	l.wg.Wait()
}

func (l *SessionLoop) runSessionWorker(id string, w *sessionWorker) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for len(w.pending) > 0 && w.ctx.Err() == nil {
		task := w.pending[0]
		w.pending[0] = sessionTask{}
		w.pending = w.pending[1:]
		l.mu.Unlock()
		task.done <- task.run(w.ctx)
		l.mu.Lock()
	}
	for _, task := range w.pending {
		task.done <- ErrSessionClosed
	}
	delete(l.workers, id)
	w.cancel()
	close(w.done)
}

func (t sessionTask) run(worker context.Context) error {
	if err := t.ctx.Err(); err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(t.ctx)
	defer cancel()
	stop := context.AfterFunc(worker, cancel)
	defer stop()
	return t.fn(ctx)
}
