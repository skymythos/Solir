package auth

import (
	"errors"
	"maps"
	"strings"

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

func supportedAgent(tool string) bool {
	return tool == "codex" || tool == "agy" || tool == "claude"
}

func (p AgentPreferences) Mode(tool, session string) string {
	if !supportedAgent(tool) || p.Modes[tool+":"+session] == AgentAsk {
		return AgentAsk
	}
	switch m := p.Modes[tool]; m {
	case AgentAuto, AgentFull:
		return m
	}
	return AgentAsk
}

func (g *Guardian) preferencesLocked() AgentPreferences {
	p := AgentPreferences{Modes: maps.Clone(g.agents.Modes), Revision: g.agents.Revision}
	if p.Modes == nil {
		p.Modes = make(map[string]string)
	}
	for _, tool := range []string{"codex", "agy", "claude"} {
		if _, set := p.Modes[tool]; !set {
			p.Modes[tool] = AgentAuto
		}
	}
	return p
}

func (g *Guardian) Preferences() AgentPreferences {
	if g == nil {
		return AgentPreferences{}
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.preferencesLocked()
}

func checkPermissionChange(tool, session, mode string, confirmed bool) error {
	if !supportedAgent(tool) || strings.ContainsAny(session, "\x00\n\r") {
		return errors.New("unknown agent or session")
	}
	if session != "" && mode != AgentAsk && mode != "inherit" {
		return errors.New("conversation permissions can only be restricted or reset")
	}
	if session == "" && mode != AgentAsk && mode != AgentAuto && (mode != AgentFull || !confirmed) {
		return errors.New("invalid or unconfirmed agent permission")
	}
	return nil
}
func (g *Guardian) UpdatePermission(tool, session, mode string, revision uint32, confirmed bool) error {
	if err := checkPermissionChange(tool, session, mode, confirmed); err != nil {
		return err
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if revision != g.agents.Revision {
		return errors.New("permissions changed in another window, refresh and try again")
	}
	p := g.preferencesLocked()
	key := tool
	if session != "" {
		key += ":" + session
	}
	p.Modes[key] = mode
	if mode == "inherit" {
		delete(p.Modes, key)
	}
	return g.savePreferencesLocked(g.policy, p)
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

func legacyPreferences(policy GuardianPolicy) AgentPreferences {
	p := AgentPreferences{Modes: make(map[string]string)}
	if !policy.Enabled || !policy.AllowLowRiskWorkspaceWrites || !policy.AllowLowRiskWorkspaceReads {
		for _, tool := range []string{"codex", "claude", "agy"} {
			p.Modes[tool] = AgentAsk
		}
	}
	return p
}

func scopedDecision(in GuardianActionInput) (string, GuardianDecisionKind, string, string) {
	if in.AgentMode != AgentAuto && in.AgentMode != AgentFull {
		return "high", GuardianEscalateHuman, "guardian", "agent requires approval"
	}
	if in.WorkspaceBound && (in.ActionKind == "workspace_read" || in.ActionKind == "workspace_write") {
		return "low", GuardianAllowLowRisk, "guardian", "agent permits this workspace operation"
	}
	if in.AgentMode == AgentFull && in.WorkspaceBound && (in.ActionKind == "command_execution" || in.ActionKind == "execute") {
		return "low", GuardianAllowLowRisk, "guardian", "agent permits sandboxed command"
	}
	return "high", GuardianEscalateHuman, "guardian", "outside agent workspace permission"
}
