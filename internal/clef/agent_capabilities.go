package clef

import (
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

func capabilityMode(mode adapters.CapabilityMode) clefpb.CapabilityMode {
	switch mode {
	case adapters.Native:
		return clefpb.CapabilityMode_CAPABILITY_MODE_NATIVE
	case adapters.Fallback:
		return clefpb.CapabilityMode_CAPABILITY_MODE_FALLBACK
	case adapters.Unavailable:
		return clefpb.CapabilityMode_CAPABILITY_MODE_UNAVAILABLE
	default:
		return clefpb.CapabilityMode_CAPABILITY_MODE_UNSUPPORTED
	}
}

func agentCapabilities(c adapters.Capabilities) *clefpb.AgentCapabilities {
	result := &clefpb.AgentCapabilities{
		Streaming:            capabilityMode(c.Streaming),
		ToolEvents:           capabilityMode(c.ToolEvents),
		Interrupt:            capabilityMode(c.Interrupt),
		Steer:                capabilityMode(c.Steer),
		Approval:             capabilityMode(c.Approval),
		UserInput:            capabilityMode(c.UserInput),
		Plan:                 capabilityMode(c.Plan),
		ImageInput:           capabilityMode(c.ImageInput),
		LocalImageInput:      capabilityMode(c.LocalImageInput),
		Compact:              capabilityMode(c.Compact),
		Resume:               capabilityMode(c.Resume),
		PersistentThreads:    capabilityMode(c.PersistentThreads),
		ImageGeneration:      capabilityMode(c.ImageGeneration),
		InteractiveApps:      capabilityMode(c.InteractiveApps),
		Memory:               capabilityMode(c.Memory),
		BackgroundProcesses:  capabilityMode(c.BackgroundProcesses),
		PromptPrediction:     capabilityMode(c.PromptPrediction),
		NegotiatesImageInput: c.NegotiatesImageInput,
	}
	if o := c.Options; o != nil {
		result.Models, result.EffortLevels = o.Models, o.EffortLevels
		result.CurrentModel, result.CurrentEffort = o.CurrentModel, o.CurrentEffort
	}
	return result
}

func compactTargetMatches(in *clefpb.CompactSessionRequest, s *clefpb.Session) bool {
	return in.ExpectedToolId != "" && in.ExpectedToolId == s.ToolId && in.ExpectedRevision == s.Revision
}
