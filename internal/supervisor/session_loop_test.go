package supervisor

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"

	"go.uber.org/goleak"
)

func TestMain(m *testing.M) {
	goleak.VerifyTestMain(m)
}

func TestSessionLoopSerializesPerSessionAndParallelizesAcrossSessions(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		loop := NewSessionLoop()
		defer loop.Close()

		var order []int
		var orderMu sync.Mutex
		var inFlight atomic.Int32
		var overlapDetected atomic.Bool

		const tasksPerSession = 16
		var wg sync.WaitGroup
		for i := range tasksPerSession {
			idx := i
			wg.Go(func() {
				err := loop.Submit(context.Background(), "sess-serial", func(_ context.Context) error {
					if inFlight.Add(1) > 1 {
						overlapDetected.Store(true)
					}
					orderMu.Lock()
					order = append(order, idx)
					orderMu.Unlock()
					inFlight.Add(-1)
					return nil
				})
				if err != nil {
					t.Errorf("Submit failed: %v", err)
				}
			})
		}
		wg.Wait()

		if overlapDetected.Load() {
			t.Fatal("detected concurrent execution within the same sessionID")
		}
		if len(order) != tasksPerSession {
			t.Fatalf("expected %d executed tasks, got %d", tasksPerSession, len(order))
		}

		// Two distinct sessions must run concurrently without blocking each other.
		s1Entered := make(chan struct{})
		s2Done := make(chan struct{})
		releaseS1 := make(chan struct{})

		go func() {
			_ = loop.Submit(context.Background(), "sess-a", func(_ context.Context) error {
				close(s1Entered)
				<-releaseS1
				return nil
			})
		}()
		<-s1Entered
		go func() {
			_ = loop.Submit(context.Background(), "sess-b", func(_ context.Context) error {
				close(s2Done)
				return nil
			})
		}()
		<-s2Done
		close(releaseS1)
		synctest.Wait()
	})
}

func TestSessionLoopStopAndCloseUnblockPendingWaiters(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		loop := NewSessionLoop()
		started := make(chan struct{})
		release := make(chan struct{})

		firstDone := make(chan error, 1)
		go func() {
			firstDone <- loop.Submit(context.Background(), "sess-stop", func(_ context.Context) error {
				close(started)
				<-release
				return nil
			})
		}()
		<-started

		secondDone := make(chan error, 1)
		go func() {
			secondDone <- loop.Submit(context.Background(), "sess-stop", func(_ context.Context) error {
				return nil
			})
		}()
		synctest.Wait()

		closeDone := make(chan struct{})
		go func() {
			loop.StopSession("sess-stop")
			close(closeDone)
		}()
		close(release)
		<-closeDone

		if err := <-firstDone; err != nil {
			t.Fatalf("first task failed: %v", err)
		}
		if err := <-secondDone; !errors.Is(err, ErrSessionClosed) && err != nil {
			t.Fatalf("expected ErrSessionClosed or nil for racing task, got %v", err)
		}

		loop.Close()
		if err := loop.Submit(context.Background(), "sess-after-close", func(_ context.Context) error { return nil }); !errors.Is(err, ErrSessionClosed) {
			t.Fatalf("expected ErrSessionClosed after Close, got %v", err)
		}
	})
}

func TestSessionLoopStopCancelsInFlightTaskContext(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		loop := NewSessionLoop()
		defer loop.Close()

		started := make(chan struct{})
		done := make(chan error, 1)
		go func() {
			done <- loop.Submit(context.Background(), "sess-cancel-inflight", func(ctx context.Context) error {
				close(started)
				<-ctx.Done()
				return ctx.Err()
			})
		}()
		<-started

		loop.StopSession("sess-cancel-inflight")
		if err := <-done; !errors.Is(err, context.Canceled) && !errors.Is(err, ErrSessionClosed) {
			t.Fatalf("expected context.Canceled or ErrSessionClosed, got %v", err)
		}
	})
}

func TestSessionStopFencesPendingTurnsUntilCurrentTurnExits(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		loop := NewSessionLoop()
		defer loop.Close()
		canceled := make(chan struct{})
		release := make(chan struct{})
		first, err := loop.Enqueue(t.Context(), "active", func(ctx context.Context) error {
			<-ctx.Done()
			close(canceled)
			<-release
			return ctx.Err()
		})
		if err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		var calls atomic.Int32
		second, err := loop.Enqueue(t.Context(), "active", func(context.Context) error { calls.Add(1); return nil })
		if err != nil {
			t.Fatal(err)
		}
		stopped := make(chan struct{})
		go func() { loop.StopSession("active"); close(stopped) }()
		<-canceled
		_, err = loop.Enqueue(t.Context(), "active", func(context.Context) error { calls.Add(1); return nil })
		close(release)
		<-stopped
		if !errors.Is(err, ErrSessionClosed) || !errors.Is(<-first, context.Canceled) || !errors.Is(<-second, ErrSessionClosed) || calls.Load() != 0 {
			t.Fatal("a turn started while stopping the session")
		}
		if err := loop.Submit(t.Context(), "active", func(context.Context) error { return nil }); err != nil {
			t.Fatal(err)
		}
	})
}
