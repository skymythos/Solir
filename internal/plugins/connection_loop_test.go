package plugins

import (
	"context"
	"testing"
	"testing/synctest"
	"time"
)

func TestConnectionLoopReplacement(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var loop ConnectionLoop
		stopped := make(chan struct{})
		loop.Start(t.Context(), func(ctx context.Context) bool {
			<-ctx.Done()
			close(stopped)
			return true
		})
		synctest.Wait()
		calls := 0
		loop.Start(t.Context(), func(context.Context) bool {
			select {
			case <-stopped:
			default:
				t.Error("previous connection still active")
			}
			calls++
			return calls == 3
		})
		synctest.Wait()
		for i, delay := range []time.Duration{time.Second, 2 * time.Second, time.Second} {
			time.Sleep(delay)
			synctest.Wait()
			if calls != i+2 {
				t.Fatalf("attempts: %d", calls)
			}
		}
		loop.Stop()
		loop.Stop()
		time.Sleep(time.Minute)
		if calls != 4 {
			t.Fatal("reconnected after stop")
		}
	})
}
