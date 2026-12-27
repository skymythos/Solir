package sandbox

import (
	"context"
	"errors"
	"math"
	"time"
)

const (
	gitQueryBudget = 20 * time.Second
	gitDiffBudget  = 15 * time.Second
	gitSyncBudget  = 25 * time.Second
)

type hostBudget time.Duration

const (
	keychainImportBudget   = hostBudget(45 * time.Second)
	keychainProbeBudget    = hostBudget(3 * time.Second)
	keychainSetupBudget    = hostBudget(3 * time.Second)
	shutdownBudget         = hostBudget(2 * time.Second)
	updaterExecutionBudget = hostBudget(15 * time.Second)
	updaterFeedBudget      = hostBudget(5 * time.Second)
)

func (limit hostBudget) bind(parent context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(parent, time.Duration(limit))
}

const (
	proxyRequestLimit   = 15 * time.Second
	headerReadLimit     = 10 * time.Second
	upstreamDialLimit   = 10 * time.Second
	defaultCommandLimit = 30 * time.Second
)

type CommandLimit struct{ duration time.Duration }

func GitQueryLimit() CommandLimit { return CommandLimit{gitQueryBudget} }
func GitDiffLimit() CommandLimit  { return CommandLimit{gitDiffBudget} }
func GitSyncLimit() CommandLimit  { return CommandLimit{gitSyncBudget} }

func ParseCommandLimit(requestedMS int64) (CommandLimit, error) {
	if requestedMS <= 0 {
		return CommandLimit{defaultCommandLimit}, nil
	}
	if requestedMS > math.MaxInt64/int64(time.Millisecond) {
		return CommandLimit{}, errors.New("command duration is too large")
	}
	return CommandLimit{time.Duration(requestedMS) * time.Millisecond}, nil
}

func commandContext(ctx context.Context, cfg ConnectorCommandSpec) (context.Context, context.CancelFunc) {
	limit := cfg.Limit.duration
	if limit <= 0 {
		limit = defaultCommandLimit
	}
	return context.WithTimeout(ctx, limit)
}
