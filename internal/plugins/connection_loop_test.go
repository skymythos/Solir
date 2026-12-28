package plugins

import (
	"context"
	"slices"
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
		started := time.Now()
		var attempts []time.Duration
		loop.Start(t.Context(), func(context.Context) bool {
			select {
			case <-stopped:
			default:
				t.Error("previous connection still active")
			}
			attempts = append(attempts, time.Since(started))
			return len(attempts) == 3
		})
		want := []time.Duration{0, time.Second, 3 * time.Second, 4 * time.Second}
		time.Sleep(want[len(want)-1])
		synctest.Wait()
		loop.Stop()
		loop.Stop()
		time.Sleep(time.Minute)
		if !slices.Equal(attempts, want) {
			t.Fatalf("attempt times: got %v, want %v", attempts, want)
		}
	})
}
