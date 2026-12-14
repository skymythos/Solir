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
	ch     chan sessionTask
	cancel context.CancelFunc
	done   chan struct{}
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

// Submit schedules fn to execute serially within sessionID's dedicated goroutine.
func (l *SessionLoop) Submit(ctx context.Context, sessionID string, fn func(context.Context) error) error {
	w, err := l.ensureWorker(sessionID)
	if err != nil {
		return err
	}
	task := sessionTask{ctx: ctx, fn: fn, done: make(chan error, 1)}
	select {
	case w.ch <- task:
	case <-w.done:
		return ErrSessionClosed
	case <-ctx.Done():
		return ctx.Err()
	}
	select {
	case err := <-task.done:
		return err
	case <-w.done:
		return ErrSessionClosed
	case <-ctx.Done():
		return ctx.Err()
	}
}

// StopSession terminates and removes the worker for sessionID, waiting until it exits.
func (l *SessionLoop) StopSession(sessionID string) {
	l.mu.Lock()
	w, ok := l.workers[sessionID]
	if ok {
		delete(l.workers, sessionID)
	}
	l.mu.Unlock()
	if ok {
		w.cancel()
		<-w.done
	}
}

// Close shuts down all session workers cleanly and waits for every worker goroutine to exit.
func (l *SessionLoop) Close() {
	l.mu.Lock()
	l.closed = true
	workers := make([]*sessionWorker, 0, len(l.workers))
	for id, w := range l.workers {
		workers = append(workers, w)
		delete(l.workers, id)
	}
	l.mu.Unlock()
	for _, w := range workers {
		w.cancel()
	}
	l.wg.Wait()
}

func (l *SessionLoop) ensureWorker(sessionID string) (*sessionWorker, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return nil, ErrSessionClosed
	}
	if w, ok := l.workers[sessionID]; ok {
		return w, nil
	}
	wCtx, cancel := context.WithCancel(context.Background())
	w := &sessionWorker{
		ch:     make(chan sessionTask, 32),
		cancel: cancel,
		done:   make(chan struct{}),
	}
	l.workers[sessionID] = w
	l.wg.Add(1)
	go l.runSessionWorker(wCtx, w)
	return w, nil
}

func (l *SessionLoop) runSessionWorker(ctx context.Context, w *sessionWorker) {
	defer l.wg.Done()
	defer close(w.done)
	for {
		select {
		case <-ctx.Done():
			drainPendingTasks(w.ch)
			return
		case t := <-w.ch:
			if t.ctx.Err() != nil {
				t.done <- t.ctx.Err()
				continue
			}
			taskCtx, cancelTask := context.WithCancel(t.ctx)
			stopLink := context.AfterFunc(ctx, cancelTask)
			err := t.fn(taskCtx)
			stopLink()
			cancelTask()
			t.done <- err
		}
	}
}

func drainPendingTasks(ch <-chan sessionTask) {
	for {
		select {
		case t := <-ch:
			t.done <- ErrSessionClosed
		default:
			return
		}
	}
}
