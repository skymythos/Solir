package projection

import (
	"slices"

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

func AgentCapabilities(c adapters.Capabilities) *clefpb.AgentCapabilities {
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
		result.Models, result.EffortLevels = slices.Clone(o.Models), slices.Clone(o.EffortLevels)
		result.CurrentModel, result.CurrentEffort = o.CurrentModel, o.CurrentEffort
		for _, option := range o.ModelOptions {
			result.ModelOptions = append(result.ModelOptions, &clefpb.RuntimeModelOption{
				Model: option.Model, DisplayName: option.DisplayName,
				EffortLevels: slices.Clone(option.EffortLevels), DefaultEffort: option.DefaultEffort,
			})
		}
	}
	return result
}
