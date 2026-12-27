package connector

import (
	"context"
	"time"
)

type tunnelBudget time.Duration

const (
	heartbeatWriteBudget = tunnelBudget(5 * time.Second)
	initialStatusBudget  = tunnelBudget(10 * time.Second)
	jobUpdateBudget      = tunnelBudget(5 * time.Second)
	rpcReplyBudget       = tunnelBudget(10 * time.Second)
)

func (limit tunnelBudget) bind(parent context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(parent, time.Duration(limit))
}

const (
	reconnectResetWindow = 10 * time.Second
	reconnectMultiplier  = 2
)
