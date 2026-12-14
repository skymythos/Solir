package adapters

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type Router struct {
	claude *ClaudeAdapter
	codex  *CodexAppServerAdapter
	acp    *ACPPool

	mu       sync.RWMutex
	closed   bool
	adapters []StructuredAdapter
	active   map[string]StructuredAdapter
}

func NewRouter(driver sandbox.Driver) *Router {
	claude := NewClaudeAdapter(driver)
	codex := NewCodexAppServerAdapter(driver)
	acp := NewACPPool(driver)
	return &Router{
		claude:   claude,
		codex:    codex,
		acp:      acp,
		adapters: []StructuredAdapter{claude, codex, acp},
		active:   make(map[string]StructuredAdapter),
	}
}

func (r *Router) Claude() *ClaudeAdapter {
	return r.claude
}

func (r *Router) Codex() *CodexAppServerAdapter {
	return r.codex
}

func (r *Router) ACP() *ACPPool {
	return r.acp
}

func (r *Router) RegisterAdapter(adapter StructuredAdapter) {
	if adapter == nil {
		return
	}
	r.mu.Lock()
	r.adapters = append([]StructuredAdapter{adapter}, r.adapters...)
	r.mu.Unlock()
}

func (r *Router) RegisterACPTool(toolID string, args []string) {
	r.acp.RegisterTool(toolID, args)
}

func (r *Router) AdapterForTool(toolID string) (StructuredAdapter, bool) {
	id := normalizeToolID(toolID)
	if id == "" {
		return nil, false
	}
	r.mu.RLock()
	list := make([]StructuredAdapter, len(r.adapters))
	copy(list, r.adapters)
	r.mu.RUnlock()

	for _, adapter := range list {
		if adapter.SupportsTool(id) {
			return adapter, true
		}
	}
	return nil, false
}

func (r *Router) TierForTool(toolID string) AdapterTier {
	if _, ok := r.AdapterForTool(toolID); ok {
		return TierStructured
	}
	return TierPTYFallback
}

func (r *Router) RunTurn(ctx context.Context, req TurnRequest, sink EventSink) (TurnResult, error) {
	if r.isClosed() {
		return TurnResult{}, ErrAdapterClosed
	}
	adapter, ok := r.AdapterForTool(req.ToolID)
	if !ok {
		return TurnResult{Tier: TierPTYFallback}, fmt.Errorf("%w: %s", ErrFallbackPTY, normalizeToolID(req.ToolID))
	}
	sessionID := strings.TrimSpace(req.SessionID)
	if sessionID != "" {
		if err := r.registerActive(sessionID, adapter); err != nil {
			return TurnResult{}, err
		}
		defer r.unregisterActive(sessionID, adapter)
	}
	return adapter.RunTurn(ctx, req, sink)
}

func (r *Router) Steer(sessionID, prompt string) error {
	adapter := r.lookupActive(strings.TrimSpace(sessionID))
	if adapter == nil {
		return ErrSessionNotActive
	}
	return adapter.Steer(sessionID, prompt)
}

func (r *Router) Interrupt(sessionID string) error {
	adapter := r.lookupActive(strings.TrimSpace(sessionID))
	if adapter == nil {
		return ErrSessionNotActive
	}
	return adapter.Interrupt(sessionID)
}

type approvalResponder interface {
	RespondApproval(sessionID, requestID, decision string) error
}

type userInputResponder interface {
	RespondUserInput(sessionID, requestID string, answers map[string][]string) error
}

func (r *Router) RespondApproval(sessionID, requestID, decision string) error {
	adapter := r.lookupActive(strings.TrimSpace(sessionID))
	if responder, ok := adapter.(approvalResponder); ok {
		return responder.RespondApproval(sessionID, requestID, decision)
	}
	if r.claude != nil && r.claude.HasThread(sessionID) {
		return r.claude.RespondApproval(sessionID, requestID, decision)
	}
	if r.codex != nil {
		return r.codex.RespondApproval(sessionID, requestID, decision)
	}
	return ErrSessionNotActive
}

func (r *Router) RespondUserInput(sessionID, requestID string, answers map[string][]string) error {
	adapter := r.lookupActive(strings.TrimSpace(sessionID))
	if responder, ok := adapter.(userInputResponder); ok {
		return responder.RespondUserInput(sessionID, requestID, answers)
	}
	if r.claude != nil && r.claude.HasThread(sessionID) {
		return r.claude.RespondUserInput(sessionID, requestID, answers)
	}
	if r.codex != nil {
		return r.codex.RespondUserInput(sessionID, requestID, answers)
	}
	return ErrSessionNotActive
}

func (r *Router) CompactThread(ctx context.Context, sessionID string) error {
	if r.codex != nil && r.codex.HasThread(sessionID) {
		return r.codex.CompactThread(ctx, sessionID)
	}
	return ErrSessionNotActive
}

func (r *Router) HasThread(sessionID string) bool {
	if r.codex != nil && r.codex.HasThread(sessionID) {
		return true
	}
	if r.claude != nil && r.claude.HasThread(sessionID) {
		return true
	}
	return false
}

func (r *Router) DropSession(sessionID string) {
	if r.codex != nil {
		r.codex.DropSession(sessionID)
	}
	if r.claude != nil {
		r.claude.DropSession(sessionID)
	}
}

func (r *Router) Close() error {
	r.mu.Lock()
	r.closed = true
	list := make([]StructuredAdapter, len(r.adapters))
	copy(list, r.adapters)
	clear(r.active)
	r.mu.Unlock()

	var errs []error
	for _, adapter := range list {
		if err := adapter.Close(); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func (r *Router) isClosed() bool {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.closed
}

func (r *Router) registerActive(sessionID string, adapter StructuredAdapter) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return ErrAdapterClosed
	}
	r.active[sessionID] = adapter
	return nil
}

func (r *Router) unregisterActive(sessionID string, adapter StructuredAdapter) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.active[sessionID] == adapter {
		delete(r.active, sessionID)
	}
}

func (r *Router) lookupActive(sessionID string) StructuredAdapter {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.active[sessionID]
}
