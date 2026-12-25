package adapters

type CapabilityMode uint8

const (
	Unsupported CapabilityMode = iota
	Native
	Fallback
	Unavailable
)

type SessionOptions struct {
	Models, EffortLevels        []string
	CurrentModel, CurrentEffort string
}

type Capabilities struct {
	Options              *SessionOptions
	Streaming            CapabilityMode
	ToolEvents           CapabilityMode
	Interrupt            CapabilityMode
	Steer                CapabilityMode
	Approval             CapabilityMode
	UserInput            CapabilityMode
	Plan                 CapabilityMode
	ImageInput           CapabilityMode
	LocalImageInput      CapabilityMode
	Compact              CapabilityMode
	Resume               CapabilityMode
	PersistentThreads    CapabilityMode
	ImageGeneration      CapabilityMode
	InteractiveApps      CapabilityMode
	Memory               CapabilityMode
	BackgroundProcesses  CapabilityMode
	PromptPrediction     CapabilityMode
	NegotiatesImageInput bool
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
	return ok && a.HasThread(sessionID)
}

func (c Capabilities) imageFallback(req TurnRequest) bool {
	return req.PathOnlyImage || (len(req.Images) > 0 && !c.NegotiatesImageInput && c.ImageInput != Native)
}
