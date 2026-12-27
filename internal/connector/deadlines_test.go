package connector

import (
	"context"
	"testing"
	"testing/synctest"
	"time"
)

func TestReconnectWakeAndCancellationPreemptDelay(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		wake := make(chan struct{})
		start := time.Now()
		ctx, cancel := context.WithCancel(t.Context())
		done := make(chan struct{})
		go func() { waitForReconnect(ctx, wake, time.Minute); close(done) }()
		synctest.Wait()
		close(wake)
		<-done
		cancel()
		waitForReconnect(ctx, nil, 0)
		waitForReconnect(ctx, nil, time.Minute)
		if !time.Now().Equal(start) {
			t.Fatal("wake or cancellation waited for retry window")
		}
		waitForReconnect(t.Context(), nil, time.Second)
		if time.Since(start) != time.Second {
			t.Fatal("retry delay was skipped")
		}
	})
}
