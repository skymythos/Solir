package adapters

import "context"

type ThreadReference struct {
	ThreadID string
	TurnID   string
	Account  string
	Fork     bool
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
	if !ok || a.Capabilities().Memory != Native {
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

func (p *parsedTurnRequest) threadAccount() string {
	if p.thread == nil {
		return ""
	}
	return p.thread.Account
}

func (p *parsedTurnRequest) resumeID() string {
	r := p.thread
	if r == nil || r.Fork || r.Account == "" || r.TurnID == "" {
		return ""
	}
	return r.ThreadID
}

func (p *parsedTurnRequest) completedThread(id, turn string) *ThreadReference {
	if p.threadAccount() == "" || id == "" || turn == "" {
		return nil
	}
	return &ThreadReference{ThreadID: id, TurnID: turn, Account: p.threadAccount()}
}
