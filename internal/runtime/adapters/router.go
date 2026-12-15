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
	claude  *ClaudeAdapter
	codex   *CodexAppServerAdapter
	acp     *ACPPool
	oneshot *CLIOneShotAdapter

	mu       sync.RWMutex
	closed   bool
	adapters []StructuredAdapter
	active   map[string]StructuredAdapter
}

func NewRouter(driver sandbox.Driver) *Router {
	claude := NewClaudeAdapter(driver)
	codex := NewCodexAppServerAdapter(driver)
	acp := NewACPPool(driver)
	oneshot := NewCLIOneShotAdapter(driver)
	return &Router{
		claude:   claude,
		codex:    codex,
		acp:      acp,
		oneshot:  oneshot,
		adapters: []StructuredAdapter{claude, codex, acp, oneshot},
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

func (r *Router) OneShot() *CLIOneShotAdapter {
	return r.oneshot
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

func (r *Router) Capabilities(toolID string) AdapterCapabilities {
	adapter, ok := r.AdapterForTool(toolID)
	if !ok {
		return AdapterCapabilities{}
	}
	return adapter.Capabilities(normalizeToolID(toolID))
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

func (r *Router) RespondApproval(sessionID, requestID, decision string) error {
	cleanID := strings.TrimSpace(sessionID)
	if adapter := r.lookupActive(cleanID); adapter != nil {
		return adapter.RespondApproval(cleanID, requestID, decision)
	}
	for _, adapter := range r.snapshotAdapters() {
		if adapter.HasThread(cleanID) {
			return adapter.RespondApproval(cleanID, requestID, decision)
		}
	}
	return ErrSessionNotActive
}

func (r *Router) RespondUserInput(sessionID, requestID string, answers map[string][]string) error {
	cleanID := strings.TrimSpace(sessionID)
	if adapter := r.lookupActive(cleanID); adapter != nil {
		return adapter.RespondUserInput(cleanID, requestID, answers)
	}
	for _, adapter := range r.snapshotAdapters() {
		if adapter.HasThread(cleanID) {
			return adapter.RespondUserInput(cleanID, requestID, answers)
		}
	}
	return ErrSessionNotActive
}

func (r *Router) CompactThread(ctx context.Context, sessionID string) error {
	cleanID := strings.TrimSpace(sessionID)
	for _, adapter := range r.snapshotAdapters() {
		if adapter.HasThread(cleanID) {
			return adapter.CompactThread(ctx, cleanID)
		}
	}
	return ErrSessionNotActive
}

func (r *Router) HasThread(sessionID string) bool {
	cleanID := strings.TrimSpace(sessionID)
	if cleanID == "" {
		return false
	}
	for _, adapter := range r.snapshotAdapters() {
		if adapter.HasThread(cleanID) {
			return true
		}
	}
	return false
}

func (r *Router) DropSession(sessionID string) {
	cleanID := strings.TrimSpace(sessionID)
	if cleanID == "" {
		return
	}
	for _, adapter := range r.snapshotAdapters() {
		adapter.DropSession(cleanID)
	}
}

func (r *Router) snapshotAdapters() []StructuredAdapter {
	r.mu.RLock()
	list := make([]StructuredAdapter, len(r.adapters))
	copy(list, r.adapters)
	r.mu.RUnlock()
	return list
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
