package clef

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

func TestApprovalCannotOutliveRecordOrParent(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		parent, cancel := context.WithCancel(t.Context())
		expiry := time.Now().Add(time.Minute)
		child, release := approvalContext(parent, expiry)
		defer release()
		expired, cleanup := approvalContext(t.Context(), expiry)
		defer cleanup()
		cancel()
		synctest.Wait()
		if !errors.Is(child.Err(), context.Canceled) || expired.Err() != nil {
			t.Fatalf("cancellation %v, independent approval %v", child.Err(), expired.Err())
		}
		<-expired.Done()
		if !errors.Is(expired.Err(), context.DeadlineExceeded) || !time.Now().Equal(expiry) {
			t.Fatalf("wrong expiry %s: %v", time.Now(), expired.Err())
		}
	})
}

func TestGatewayOperationBudgetsRespectShorterDeadlines(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		parent, stop := context.WithTimeout(t.Context(), time.Second)
		defer stop()
		for _, tc := range []struct {
			op   gatewayBudget
			want time.Duration
		}{
			{navigationBudget("swift"), 38 * time.Second}, {navigationBudget("go"), 18 * time.Second}, {remoteSendBudget, 30 * time.Second}, {remoteFinishBudget, 10 * time.Second},
		} {
			scoped, release := tc.op.bind(t.Context())
			at, ok := scoped.Deadline()
			release()
			if !ok || time.Until(at) != tc.want {
				t.Fatalf("operation %v has deadline %v", tc.op, time.Until(at))
			}
			shorter, cancel := tc.op.bind(parent)
			at, ok = shorter.Deadline()
			cancel()
			if !ok || time.Until(at) != time.Second {
				t.Fatal("operation extended parent deadline")
			}
		}
	})
}
