package tools

import (
	"context"
	"time"
)

type probeBudget time.Duration

const (
	agyCatalogBudget   = probeBudget(6 * time.Second)
	cliTokenBudget     = probeBudget(5 * time.Second)
	versionProbeBudget = probeBudget(2 * time.Second)
)

func (limit probeBudget) bind(parent context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(parent, time.Duration(limit))
}
