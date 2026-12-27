package projects

import (
	"context"
	"time"
)

type gitBudget time.Duration

const (
	generatedDiffBudget  = gitBudget(time.Second)
	reviewContentBudget  = gitBudget(10 * time.Second)
	reviewMetadataBudget = gitBudget(5 * time.Second)
	workspaceWalkBudget  = gitBudget(5 * time.Second)
)

func (limit gitBudget) bind(parent context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(parent, time.Duration(limit))
}
