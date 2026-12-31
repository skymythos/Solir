package auth

import (
	"errors"
	"maps"
	"slices"

	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

const (
	AgentAsk  = "ask"
	AgentAuto = "auto"
	AgentFull = "full"
)

type AgentPreferences struct {
	Modes    map[string]string `json:"agentModes,omitempty"`
	Revision uint32            `json:"revision,omitempty"`
}

type savedGuardian struct {
	GuardianPolicy
	AgentPreferences
}

func (g *Guardian) supportedAgent(tool string) bool {
	return slices.Contains(g.runtimes, tool)
}

func (g *Guardian) preferencesLocked() AgentPreferences {
	p := AgentPreferences{Modes: maps.Clone(g.agents.Modes), Revision: g.agents.Revision}
	if p.Modes == nil {
		p.Modes = make(map[string]string)
	}
	for _, tool := range g.runtimes {
		if _, set := p.Modes[tool]; !set {
			p.Modes[tool] = AgentAuto
		}
	}
	return p
}

func (g *Guardian) savePreferencesLocked(policy GuardianPolicy, p AgentPreferences) error {
	p.Revision++
	if p.Revision == 0 {
		return errors.New("permission revision overflow")
	}
	if err := statefile.WriteJSON(g.policyPath, savedGuardian{policy, p}); err != nil {
		return err
	}
	g.agents = p
	g.policy = policy
	return nil
}

func (g *Guardian) legacyPreferences(policy GuardianPolicy) AgentPreferences {
	p := AgentPreferences{Modes: make(map[string]string)}
	if !policy.Enabled || !policy.AllowLowRiskWorkspaceWrites || !policy.AllowLowRiskWorkspaceReads {
		for _, tool := range g.runtimes {
			p.Modes[tool] = AgentAsk
		}
	}
	return p
}
