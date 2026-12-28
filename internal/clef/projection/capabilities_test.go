package projection

import (
	"slices"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

func TestAgentCapabilitiesModelOptions(t *testing.T) {
	options := &adapters.SessionOptions{
		Models: []string{"model-a", "model-b"}, EffortLevels: []string{"low"},
		CurrentModel: "model-a", CurrentEffort: "low",
		ModelOptions: []adapters.RuntimeModelOption{
			{Model: "model-a", DisplayName: "Model A", EffortLevels: []string{"low"}, DefaultEffort: "low"},
			{Model: "model-b", EffortLevels: []string{"high", "xhigh"}, DefaultEffort: "high"},
		},
	}
	caps := AgentCapabilities(adapters.Capabilities{Options: options})
	options.Models[0], options.EffortLevels[0], options.ModelOptions[1].EffortLevels[0] = "other", "other", "other"
	if len(caps.ModelOptions) != 2 || caps.Models[0] != "model-a" || caps.CurrentModel != "model-a" || caps.CurrentEffort != "low" || caps.EffortLevels[0] != "low" {
		t.Fatalf("wrong selected model snapshot %v", caps)
	}
	second := caps.ModelOptions[1]
	if caps.ModelOptions[0].DisplayName != "Model A" || second.Model != "model-b" || second.DefaultEffort != "high" || !slices.Equal(second.EffortLevels, []string{"high", "xhigh"}) {
		t.Fatalf("wrong model options %v", caps.ModelOptions)
	}
	if AgentCapabilities(adapters.Capabilities{}).ModelOptions != nil {
		t.Fatal("empty capabilities advertised models")
	}
}
