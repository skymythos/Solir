package supervisor

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

// RunState enumerates the asynchronous supervisor run lifecycle (Research Blueprint §4.4).
type RunState string

const (
	RunQueued          RunState = "queued"
	RunRunning         RunState = "running"
	RunWaitingApproval RunState = "waiting_approval"
	RunResuming        RunState = "resuming"
	RunCompleted       RunState = "completed"
	RunFailed          RunState = "failed"
	RunCancelled       RunState = "cancelled"
)

// RunApprovalDecision carries the human/IM/biometric approval resolution.
type RunApprovalDecision struct {
	Approved bool      `json:"approved"`
	Actor    string    `json:"actor"`
	Comment  string    `json:"comment,omitempty"`
	Decided  time.Time `json:"decidedAt"`
}

// AsyncRun represents a live non-blocking execution that genuinely suspends at approval gates
// and resumes its continuation once authorized.
type AsyncRun struct {
	ID             string               `json:"id"`
	SessionID      string               `json:"sessionId"`
	Goal           string               `json:"goal"`
	CLI            string               `json:"cli"`
	State          RunState             `json:"state"`
	NeedsApproval  bool                 `json:"needsApproval"`
	ApprovalAction string               `json:"approvalAction,omitempty"`
	ImpactScope    string               `json:"impactScope,omitempty"`
	Decision       *RunApprovalDecision `json:"decision,omitempty"`
	Output         string               `json:"output,omitempty"`
	Error          string               `json:"error,omitempty"`
	CreatedAt      time.Time            `json:"createdAt"`
	UpdatedAt      time.Time            `json:"updatedAt"`
}

// StartRunRequest starts an async run on the RunCoordinator.
type StartRunRequest struct {
	SessionID    string                                                  `json:"sessionId"`
	Goal         string                                                  `json:"goal"`
	CLI          string                                                  `json:"cli"`
	ForceApprove bool                                                    `json:"forceApprove,omitempty"`
	ResumeFn     func(ctx context.Context, run AsyncRun) (string, error) `json:"-"`
}

type liveRunHandle struct {
	run        AsyncRun
	decisionCh chan RunApprovalDecision
	doneCh     chan struct{}
	cancel     context.CancelFunc
}

// RunCoordinator manages concurrent asynchronous runs with real approval pause/resume.
type RunCoordinator struct {
	mu       sync.RWMutex
	bus      *bus.EventBus
	sessions *sessionlog.Store
	runs     map[string]*liveRunHandle
}

// NewRunCoordinator constructs an async run coordinator wired to EventBus and zero-SQLite sessionlog.
func NewRunCoordinator(eb *bus.EventBus, sessions *sessionlog.Store) *RunCoordinator {
	return &RunCoordinator{
		bus:      eb,
		sessions: sessions,
		runs:     make(map[string]*liveRunHandle),
	}
}

type validatedStartRun struct {
	sessionID    string
	goal         string
	cli          string
	forceApprove bool
	resumeFn     func(ctx context.Context, run AsyncRun) (string, error)
}

func fallbackNonEmpty(val, fallback string) string {
	if trimmed := strings.TrimSpace(val); trimmed != "" {
		return trimmed
	}
	return fallback
}

func parseStartRunRequest(req StartRunRequest) (validatedStartRun, error) {
	goal := strings.TrimSpace(req.Goal)
	if goal == "" {
		return validatedStartRun{}, errors.New("goal is required")
	}
	return validatedStartRun{
		sessionID:    fallbackNonEmpty(req.SessionID, "sess-default"),
		goal:         goal,
		cli:          fallbackNonEmpty(req.CLI, "auto"),
		forceApprove: req.ForceApprove,
		resumeFn:     req.ResumeFn,
	}, nil
}

// StartRun launches a goroutine-backed run that streams events and pauses at high-risk gates.
func (c *RunCoordinator) StartRun(parentCtx context.Context, req StartRunRequest) (AsyncRun, error) {
	parsed, err := parseStartRunRequest(req)
	if err != nil {
		return AsyncRun{}, err
	}

	now := time.Now().UTC()
	runID := fmt.Sprintf("run-%d", now.UnixNano())
	needsApproval := parsed.forceApprove || isHighRiskGoal(parsed.goal)
	run := AsyncRun{
		ID:            runID,
		SessionID:     parsed.sessionID,
		Goal:          parsed.goal,
		CLI:           parsed.cli,
		State:         RunQueued,
		NeedsApproval: needsApproval,
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	if needsApproval {
		run.ApprovalAction = fmt.Sprintf("Execute controlled action: %s", parsed.goal)
		run.ImpactScope = "Modifies local repository or external state; requires explicit human approval"
	}

	runCtx, cancel := context.WithCancel(parentCtx)
	handle := &liveRunHandle{
		run:        run,
		decisionCh: make(chan RunApprovalDecision, 1),
		doneCh:     make(chan struct{}),
		cancel:     cancel,
	}
	c.mu.Lock()
	c.pruneCompletedRunsLocked()
	c.runs[runID] = handle
	c.mu.Unlock()

	go c.executeRun(runCtx, handle, parsed.resumeFn)
	return run, nil
}

const maxRetainedRuns = 256

func (c *RunCoordinator) pruneCompletedRunsLocked() {
	if len(c.runs) < maxRetainedRuns {
		return
	}
	for id, h := range c.runs {
		if h.run.State == RunCompleted || h.run.State == RunFailed || h.run.State == RunCancelled {
			delete(c.runs, id)
			if len(c.runs) < maxRetainedRuns {
				return
			}
		}
	}
}

// GetRun returns the latest immutable snapshot of an async run.
func (c *RunCoordinator) GetRun(runID string) (AsyncRun, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	h, ok := c.runs[runID]
	if !ok {
		return AsyncRun{}, false
	}
	return h.run, true
}

// WaitRun blocks until the run completes, fails, or is cancelled (useful in tests/CLI).
func (c *RunCoordinator) WaitRun(ctx context.Context, runID string) (AsyncRun, error) {
	c.mu.RLock()
	h, ok := c.runs[runID]
	c.mu.RUnlock()
	if !ok {
		return AsyncRun{}, fmt.Errorf("run %s not found", runID)
	}
	select {
	case <-h.doneCh:
		snap, _ := c.GetRun(runID)
		return snap, nil
	case <-ctx.Done():
		return AsyncRun{}, ctx.Err()
	}
}

// ResolveApproval delivers a human/IM/biometric decision to a genuinely suspended run.
func (c *RunCoordinator) ResolveApproval(runID string, approved bool, actor, comment string) (AsyncRun, error) {
	runID = strings.TrimSpace(runID)
	c.mu.RLock()
	h, ok := c.runs[runID]
	c.mu.RUnlock()
	if !ok {
		return AsyncRun{}, fmt.Errorf("run %s not found", runID)
	}

	decision := RunApprovalDecision{
		Approved: approved,
		Actor:    fallbackNonEmpty(actor, "Local Owner"),
		Comment:  strings.TrimSpace(comment),
		Decided:  time.Now().UTC(),
	}
	select {
	case h.decisionCh <- decision:
		snap, _ := c.GetRun(runID)
		return snap, nil
	default:
		return AsyncRun{}, fmt.Errorf("run %s already has a pending or completed decision", runID)
	}
}

func (c *RunCoordinator) executeRun(
	ctx context.Context,
	h *liveRunHandle,
	resumeFn func(context.Context, AsyncRun) (string, error),
) {
	defer h.cancel()
	defer close(h.doneCh)

	c.transition(h, RunRunning, "run.started", bus.FrameKindEvent, map[string]any{"goal": h.run.Goal})
	if h.run.NeedsApproval {
		if !c.awaitApprovalGate(ctx, h) {
			return
		}
		c.transition(h, RunResuming, "run.resuming", bus.FrameKindEvent, map[string]any{"actor": h.run.Decision.Actor})
	}

	var output string
	var err error
	if resumeFn != nil {
		output, err = resumeFn(ctx, h.run)
	} else {
		output = fmt.Sprintf("Completed controlled async execution: %s", h.run.Goal)
	}
	if err != nil {
		c.mu.Lock()
		h.run.Error = err.Error()
		c.mu.Unlock()
		c.transition(h, RunFailed, "run.failed", bus.FrameKindEvent, map[string]any{"error": err.Error()})
		return
	}

	c.mu.Lock()
	h.run.Output = output
	c.mu.Unlock()
	c.transition(h, RunCompleted, "run.completed", bus.FrameKindTokenDelta, map[string]any{"output": output})
}

func (c *RunCoordinator) awaitApprovalGate(ctx context.Context, h *liveRunHandle) bool {
	c.transition(h, RunWaitingApproval, "approval.requested", bus.FrameKindApproval, map[string]any{
		"runId":       h.run.ID,
		"action":      h.run.ApprovalAction,
		"impactScope": h.run.ImpactScope,
	})
	select {
	case <-ctx.Done():
		c.transition(h, RunCancelled, "run.cancelled", bus.FrameKindEvent, map[string]any{"reason": "context cancelled"})
		return false
	case decision := <-h.decisionCh:
		c.mu.Lock()
		h.run.Decision = &decision
		c.mu.Unlock()
		c.emitEvent(h, "approval.resolved", bus.FrameKindApproval, decision)
		if !decision.Approved {
			c.transition(h, RunCancelled, "run.rejected", bus.FrameKindEvent, map[string]any{
				"actor":   decision.Actor,
				"comment": decision.Comment,
			})
			return false
		}
		return true
	}
}

func (c *RunCoordinator) transition(h *liveRunHandle, next RunState, eventType string, kind bus.FrameKind, payload any) {
	c.mu.Lock()
	h.run.State = next
	h.run.UpdatedAt = time.Now().UTC()
	c.mu.Unlock()
	c.emitEvent(h, eventType, kind, payload)
}

func (c *RunCoordinator) emitEvent(h *liveRunHandle, eventType string, kind bus.FrameKind, payload any) {
	if c.bus != nil {
		c.bus.Publish(kind, h.run.SessionID, h.run.ID, eventType, payload)
	}
	if c.sessions != nil {
		if _, _, err := c.sessions.Append(sessionlog.AppendInput{
			SessionID: h.run.SessionID,
			CLI:       h.run.CLI,
			Type:      eventType,
			BlockID:   h.run.ID,
			BlockKind: sessionlog.BlockNotice,
			Payload:   payload,
		}); err != nil {
			slog.Debug("async run sessionlog append failed", "runId", h.run.ID, "err", err)
		}
	}
}

func isHighRiskGoal(goal string) bool {
	lower := strings.ToLower(goal)
	for _, kw := range []string{"deploy", "push", "merge", "delete", "migrate", "release", "publish", "drop", "truncate"} {
		if strings.Contains(lower, kw) {
			return true
		}
	}
	return false
}
