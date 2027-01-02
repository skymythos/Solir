package adapters

import (
	"context"
	"time"
)

type workerBudget time.Duration

const (
	acpCloseBudget        = workerBudget(1500 * time.Millisecond)
	acpConfigBudget       = workerBudget(5 * time.Second)
	acpInitBudget         = workerBudget(15 * time.Second)
	acpOpenBudget         = workerBudget(30 * time.Second)
	codexAccountBudget    = workerBudget(2 * time.Second)
	codexModelListBudget  = workerBudget(5 * time.Second)
	codexAttachmentBudget = workerBudget(5 * time.Second)
	codexCancelBudget     = workerBudget(2 * time.Second)
	codexControlBudget    = workerBudget(10 * time.Second)
	codexInitBudget       = workerBudget(15 * time.Second)
)

func (limit workerBudget) bind(parent context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(parent, time.Duration(limit))
}

const (
	pendingPredictionLimit = 3 * time.Second
	codexDefaultIdleTTL    = 5 * time.Minute
	codexDefaultMaxIdle    = 2
	acpDefaultMaxIdle      = 2
)

func predictionExpiry(expire func()) *time.Timer {
	return time.AfterFunc(pendingPredictionLimit, expire)
}

func scheduleIdleTimer(ttl time.Duration, expire func()) *time.Timer {
	return time.AfterFunc(ttl, expire)
}
