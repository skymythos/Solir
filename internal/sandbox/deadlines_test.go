package sandbox

import (
	"context"
	"errors"
	"math"
	"testing"
	"testing/synctest"
	"time"
)

func TestCommandLimitsPreserveCancellationAndRejectOverflow(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		if _, err := ParseCommandLimit(math.MaxInt64); err == nil {
			t.Fatal("overflow accepted")
		}
		for _, tc := range []struct {
			ms   int64
			want time.Duration
		}{{-1, 30 * time.Second}, {0, 30 * time.Second}, {150, 150 * time.Millisecond}} {
			limit, err := ParseCommandLimit(tc.ms)
			if err != nil {
				t.Fatal(err)
			}
			start := time.Now()
			ctx, release := commandContext(t.Context(), ConnectorCommandSpec{Limit: limit})
			<-ctx.Done()
			release()
			if !errors.Is(ctx.Err(), context.DeadlineExceeded) || time.Since(start) != tc.want {
				t.Fatalf("unexpected expiry %v at %v", ctx.Err(), time.Since(start))
			}
		}
		parent, abort := context.WithCancel(t.Context())
		ctx, cleanup := commandContext(parent, ConnectorCommandSpec{Limit: GitSyncLimit()})
		defer cleanup()
		abort()
		synctest.Wait()
		if !errors.Is(ctx.Err(), context.Canceled) {
			t.Fatal(ctx.Err())
		}
	})
}
