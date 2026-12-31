package agentio

import (
	"context"
	"sync"
)

const defaultQueueCapacity = 256

type queuedEntry[T any] struct {
	val      T
	terminal bool
}

type BoundedQueue[T any] struct {
	mu       sync.Mutex
	items    []queuedEntry[T]
	capacity int
	closed   bool
	closeErr error
	notify   chan struct{}
	closedCh chan struct{}
	closeRun sync.Once
}

func NewBoundedQueue[T any](capacity int) *BoundedQueue[T] {
	if capacity <= 0 {
		capacity = defaultQueueCapacity
	}
	return &BoundedQueue[T]{
		capacity: capacity,
		notify:   make(chan struct{}, 1),
		closedCh: make(chan struct{}),
	}
}

func (q *BoundedQueue[T]) Push(val T, terminal bool) bool {
	q.mu.Lock()
	if q.closed {
		q.mu.Unlock()
		return false
	}
	dropped := false
	if len(q.items) >= q.capacity {
		q.evictOneLocked()
		dropped = true
	}
	q.items = append(q.items, queuedEntry[T]{val: val, terminal: terminal})
	q.mu.Unlock()
	select {
	case q.notify <- struct{}{}:
	default:
	}
	return dropped
}

func (q *BoundedQueue[T]) evictOneLocked() {
	evictIdx := 0
	for idx, entry := range q.items {
		if !entry.terminal {
			evictIdx = idx
			break
		}
	}
	copy(q.items[evictIdx:], q.items[evictIdx+1:])
	var zero queuedEntry[T]
	q.items[len(q.items)-1] = zero
	q.items = q.items[:len(q.items)-1]
}

func (q *BoundedQueue[T]) Pop(ctx context.Context) (T, bool, error) {
	var zero T
	for {
		q.mu.Lock()
		if len(q.items) > 0 {
			item := q.items[0].val
			var blank queuedEntry[T]
			copy(q.items, q.items[1:])
			q.items[len(q.items)-1] = blank
			q.items = q.items[:len(q.items)-1]
			q.mu.Unlock()
			return item, true, nil
		}
		if q.closed {
			err := q.closeErr
			q.mu.Unlock()
			return zero, false, err
		}
		q.mu.Unlock()

		select {
		case <-q.notify:
		case <-q.closedCh:
		case <-ctx.Done():
			return zero, false, ctx.Err()
		}
	}
}

func (q *BoundedQueue[T]) CloseWithErr(err error) {
	q.mu.Lock()
	q.closed = true
	if q.closeErr == nil {
		q.closeErr = err
	}
	q.mu.Unlock()
	q.closeRun.Do(func() {
		close(q.closedCh)
	})
}

func (q *BoundedQueue[T]) Len() int {
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.items)
}
