package plugins

import (
	"context"
	"sync"
	"time"
)

const (
	maxReconnectDelay   = 30 * time.Second
	reconnectMultiplier = 2
)

type ConnectionLoop struct {
	mu     sync.Mutex
	cancel context.CancelFunc
	done   chan struct{}
}

func (l *ConnectionLoop) Start(parent context.Context, session func(context.Context) bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.stopLocked()
	ctx, cancel := context.WithCancel(parent)
	done := make(chan struct{})
	l.cancel, l.done = cancel, done
	go func() {
		defer close(done)
		reconnect(ctx, session)
	}()
}

func (l *ConnectionLoop) Stop() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.stopLocked()
}

func (l *ConnectionLoop) stopLocked() {
	if l.cancel == nil {
		return
	}
	l.cancel()
	<-l.done
	l.cancel, l.done = nil, nil
}

func reconnect(ctx context.Context, session func(context.Context) bool) {
	backoff := time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		wasConnected := session(ctx)
		if ctx.Err() != nil {
			return
		}
		if wasConnected {
			backoff = time.Second
		}
		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		if backoff < maxReconnectDelay {
			backoff *= reconnectMultiplier
		}
	}
}
