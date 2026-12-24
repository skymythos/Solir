package adapters

type CapabilityMode uint8

const (
	Unsupported CapabilityMode = iota
	Native
	Fallback
	Unavailable
)

type Capabilities struct {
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
	return adapter.Capabilities()
}

func interactiveCapabilities() Capabilities {
	return Capabilities{
		Streaming: Native, ToolEvents: Native, Interrupt: Native, Steer: Native,
		Approval: Native, UserInput: Native, Plan: Native, ImageInput: Native, LocalImageInput: Fallback, Resume: Native,
	}
}

func (*CodexAppServerAdapter) Capabilities() Capabilities {
	c := interactiveCapabilities()
	c.LocalImageInput = Native
	c.Compact, c.PersistentThreads, c.ImageGeneration = Native, Native, Native
	c.InteractiveApps, c.Memory, c.BackgroundProcesses = Native, Native, Native
	return c
}

func (a *ClaudeAdapter) Capabilities() Capabilities {
	c := interactiveCapabilities()
	if !a.stdinStream {
		c.Steer, c.Approval, c.UserInput, c.ImageInput = Fallback, Unavailable, Unavailable, Fallback
	}
	return c
}

func (*ACPPool) Capabilities() Capabilities {
	c := interactiveCapabilities()
	c.Steer, c.ImageInput, c.NegotiatesImageInput = Fallback, Fallback, true
	return c
}

func (*CLIOneShotAdapter) Capabilities() Capabilities {
	return Capabilities{Interrupt: Native, Steer: Fallback, ImageInput: Fallback, LocalImageInput: Fallback}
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
