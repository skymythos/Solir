package adapters

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

type Router struct {
	mu       sync.RWMutex
	closed   bool
	adapters []StructuredAdapter
	active   map[string]StructuredAdapter
}

func NewRouter(driver agentio.Driver, extra ...StructuredAdapter) *Router {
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

type ResidentWorkerProvider interface {
	HasResidentWorker(toolID string) bool
}

func (r *Router) HasResidentWorker(toolID string) bool {
	if r == nil || r.isClosed() {
		return false
	}
	adapter, ok := r.adapterForTool(toolID)
	if !ok {
		return false
	}
	provider, ok := adapter.(ResidentWorkerProvider)
	return ok && provider.HasResidentWorker(normalizeToolID(toolID))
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

func (r *Router) Capabilities(toolID string) Capabilities {
	if r == nil || r.isClosed() {
		return Capabilities{}
	}
	adapter, ok := r.adapterForTool(toolID)
	if !ok {
		return Capabilities{}
	}
	return capabilitiesForTool(adapter, toolID)
}

type ToolCapabilityProvider interface {
	ToolCapabilities(toolID string) Capabilities
}

func capabilitiesForTool(a StructuredAdapter, toolID string) Capabilities {
	if provider, ok := a.(ToolCapabilityProvider); ok {
		return supportedCapabilities(a, provider.ToolCapabilities(normalizeToolID(toolID)))
	}
	return supportedCapabilities(a, a.Capabilities())
}

func supportedCapabilities(a StructuredAdapter, c Capabilities) Capabilities {
	if _, ok := a.(MemoryProvider); !ok {
		c.Memory = Unsupported
	}
	if _, ok := a.(BackgroundProcessProvider); !ok {
		c.BackgroundProcesses = Unsupported
	}
	if _, ok := a.(ImageProvider); !ok {
		c.ImageGeneration = Unsupported
	}
	if _, ok := a.(MCPAppProvider); !ok {
		c.InteractiveApps = Unsupported
	}
	return c
}

func interactiveCapabilities() Capabilities {
	return Capabilities{
		Streaming: Native, ToolEvents: Native, Interrupt: Native, Steer: Native,
		Approval: Native, UserInput: Native, Plan: Native, ImageInput: Native, LocalImageInput: Fallback, Resume: Native,
	}
}

func (*CodexAppServerAdapter) Capabilities() Capabilities {
	c := interactiveCapabilities()
	c.PromptPrediction = Native
	c.LocalImageInput = Native
	c.Compact, c.PersistentThreads, c.ImageGeneration = Native, Native, Native
	c.InteractiveApps, c.Memory, c.BackgroundProcesses = Native, Native, Native
	return c
}

func (a *ClaudeAdapter) Capabilities() Capabilities {
	c := interactiveCapabilities()
	c.PromptPrediction = Native
	c.InteractiveApps, c.PersistentThreads = Native, Native
	if !a.stdinStream {
		c.Steer, c.Approval, c.UserInput, c.ImageInput = Fallback, Unavailable, Unavailable, Fallback
	}
	return c
}

func (*ACPPool) Capabilities() Capabilities {
	c := interactiveCapabilities()
	c.InteractiveApps = Native
	c.PersistentThreads = Fallback
	c.Steer, c.ImageInput, c.NegotiatesImageInput = Fallback, Fallback, true
	return c
}

func (p *ACPPool) ToolCapabilities(toolID string) Capabilities {
	if !p.SupportsTool(toolID) {
		return Capabilities{}
	}
	c := p.Capabilities()
	if toolID == "dsh" {
		c.Plan, c.UserInput, c.InteractiveApps = Unsupported, Unsupported, Unsupported
	}
	return c
}

func (r *Router) CanCompact(toolID, sessionID string) bool {
	if r.Capabilities(toolID).Compact != Native || sessionID == "" {
		return false
	}
	a, ok := r.adapterForTool(toolID)
	return ok && a != nil && a.HasThread(sessionID)
}

func (c Capabilities) imageFallback(req TurnRequest) bool {
	return req.PathOnlyImage || (len(req.Images) > 0 && !c.NegotiatesImageInput && c.ImageInput != Native)
}

type MemoryProvider interface {
	HasThreadMemory(string, ThreadReference) bool
	ReadThreadMemory(context.Context, string, ThreadReference) (string, error)
	SetMemoryMode(context.Context, string, ThreadReference, bool) (bool, error)
}

func (r *Router) memoryProvider(sessionID string) MemoryProvider {
	if r == nil || r.isClosed() {
		return nil
	}
	a := r.threadAdapter(sessionID)
	provider, ok := a.(MemoryProvider)
	if a == nil || !ok || a.Capabilities().Memory != Native {
		return nil
	}
	return provider
}

func (r *Router) HasThreadMemory(sid string, ref ThreadReference) bool {
	p := r.memoryProvider(sid)
	return p != nil && p.HasThreadMemory(sid, ref)
}

func (r *Router) ReadThreadMemory(ctx context.Context, sid string, ref ThreadReference) (string, error) {
	p := r.memoryProvider(sid)
	if p == nil {
		return "", ErrSessionNotActive
	}
	return p.ReadThreadMemory(ctx, sid, ref)
}

func (r *Router) SetMemoryMode(ctx context.Context, sid string, ref ThreadReference, enabled bool) (bool, error) {
	p := r.memoryProvider(sid)
	if p == nil {
		return false, nil
	}
	return p.SetMemoryMode(ctx, sid, ref, enabled)
}

type SessionCapabilityProvider interface {
	SessionCapabilities(toolID, sessionID string) (Capabilities, bool)
}

func (r *Router) SessionCapabilities(toolID, sessionID string) (Capabilities, bool) {
	if r == nil || r.isClosed() || sessionID == "" {
		return Capabilities{}, false
	}
	a, _ := r.adapterForTool(toolID)
	p, ok := a.(SessionCapabilityProvider)
	if !ok {
		return Capabilities{}, false
	}
	c, found := p.SessionCapabilities(normalizeToolID(toolID), sessionID)
	return supportedCapabilities(a, c), found
}
