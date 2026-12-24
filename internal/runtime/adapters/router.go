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
	mu       sync.RWMutex
	closed   bool
	adapters []StructuredAdapter
	active   map[string]StructuredAdapter
}

func NewRouter(driver sandbox.Driver, extra ...StructuredAdapter) *Router {
	return &Router{
		adapters: append(extra, NewClaudeAdapter(driver), NewCodexAppServerAdapter(driver), NewACPPool(driver)),
		active:   make(map[string]StructuredAdapter),
	}
}

func (r *Router) adapterForTool(toolID string) (StructuredAdapter, bool) {
	id := normalizeToolID(toolID)
	if id == "" {
		return nil, false
	}
	for _, adapter := range r.adapters {
		if adapter.SupportsTool(id) {
			return adapter, true
		}
	}
	return nil, false
}

func (r *Router) TierForTool(toolID string) AdapterTier {
	if _, ok := r.adapterForTool(toolID); ok {
		return TierStructured
	}
	return TierPTYFallback
}

func (r *Router) RunTurn(ctx context.Context, req TurnRequest, sink EventSink) (TurnResult, error) {
	if r.isClosed() {
		return TurnResult{}, ErrAdapterClosed
	}
	adapter, ok := r.adapterForTool(req.ToolID)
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
	caps := capabilitiesForTool(adapter, req.ToolID)
	if strings.EqualFold(req.CollaborationMode, "plan") && caps.Plan != Native {
		return TurnResult{}, errors.New("plan mode is unavailable for this agent")
	}
	if sink != nil && caps.imageFallback(req) {
		sink(CanonicalEvent{Kind: EventImageFallback, SessionID: sessionID, RunID: req.RunID, ToolID: req.ToolID})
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

func (r *Router) threadAdapter(sessionID string) StructuredAdapter {
	if sessionID == "" {
		return nil
	}
	for _, adapter := range r.adapters {
		if adapter.HasThread(sessionID) {
			return adapter
		}
	}
	return nil
}

func (r *Router) requestAdapter(sessionID string) StructuredAdapter {
	if adapter := r.lookupActive(sessionID); adapter != nil {
		return adapter
	}
	return r.threadAdapter(sessionID)
}

func (r *Router) RespondApproval(sessionID, requestID, decision string) error {
	id := strings.TrimSpace(sessionID)
	adapter := r.requestAdapter(id)
	if adapter == nil {
		return ErrSessionNotActive
	}
	return adapter.RespondApproval(id, requestID, decision)
}

func (r *Router) RespondUserInput(sessionID, requestID string, answers map[string][]string) error {
	id := strings.TrimSpace(sessionID)
	adapter := r.requestAdapter(id)
	if adapter == nil {
		return ErrSessionNotActive
	}
	return adapter.RespondUserInput(id, requestID, answers)
}

func (r *Router) CompactThread(ctx context.Context, toolID, sessionID string) error {
	id := strings.TrimSpace(sessionID)
	adapter, ok := r.adapterForTool(toolID)
	if !ok || r.isClosed() || !adapter.HasThread(id) {
		return ErrSessionNotActive
	}
	if capabilitiesForTool(adapter, toolID).Compact != Native {
		return ErrCompactNotSupported
	}
	return adapter.CompactThread(ctx, id)
}

func (r *Router) DropSession(sessionID string) {
	cleanID := strings.TrimSpace(sessionID)
	if cleanID == "" {
		return
	}
	for _, adapter := range r.adapters {
		adapter.DropSession(cleanID)
	}
}

func (r *Router) Close() error {
	r.mu.Lock()
	r.closed = true
	clear(r.active)
	r.mu.Unlock()

	var errs []error
	for _, adapter := range r.adapters {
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
	if r.active[sessionID] != nil {
		return fmt.Errorf("%w: session already running", ErrInvalidRequest)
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
