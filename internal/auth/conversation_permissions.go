package auth

import (
	"errors"
	"maps"
	"strings"
)

type ConversationAccess struct {
	Mode   string
	Target string
}

func (g *Guardian) SecurityRevision() uint32 {
	if g == nil {
		return 0
	}
	g.mu.RLock()
	defer g.mu.RUnlock()
	return g.securityRevision
}

func (g *Guardian) ConversationPreferences() (AgentPreferences, map[string]ConversationAccess) {
	g.mu.RLock()
	defer g.mu.RUnlock()
	p := g.preferencesLocked()
	for key, mode := range p.Modes {
		tool, _, scoped := strings.Cut(key, ":")
		if !g.supportedAgent(tool) {
			delete(p.Modes, key)
			continue
		}
		if mode == AgentFull || scoped {
			p.Modes[key] = AgentAsk
		}
	}
	return p, maps.Clone(g.conversations)
}

func (g *Guardian) ConversationMode(tool, session, target string) (string, uint32) {
	g.mu.RLock()
	defer g.mu.RUnlock()
	if !g.supportedAgent(tool) {
		return AgentAsk, g.securityRevision
	}
	key := tool + ":" + session
	if choice, ok := g.conversations[key]; ok {
		if choice.Target == target && target != "" {
			return choice.Mode, g.securityRevision
		}
		return AgentAsk, g.securityRevision
	}
	p := g.preferencesLocked()
	if _, ok := p.Modes[key]; ok || p.Modes[tool] != AgentAuto {
		return AgentAsk, g.securityRevision
	}
	return AgentAuto, g.securityRevision
}

func (g *Guardian) checkConversationChoice(tool, session, target, mode string, confirmed bool) error {
	if !g.supportedAgent(tool) || session == "" || target == "" || strings.ContainsAny(session, ":\x00\n\r") {
		return errors.New("invalid conversation scope")
	}
	switch mode {
	case AgentAsk, AgentAuto, "inherit":
	case AgentFull:
		if !confirmed {
			return errors.New("full access requires local confirmation")
		}
	default:
		return errors.New("unknown conversation permission")
	}
	return nil
}

func (g *Guardian) SetConversationMode(tool, session, target, mode string, revision uint32, confirmed bool) error {
	if err := g.checkConversationChoice(tool, session, target, mode, confirmed); err != nil {
		return err
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if revision != g.agents.Revision {
		return errors.New("permissions changed in another window, refresh and try again")
	}
	p := g.preferencesLocked()
	key := tool + ":" + session
	p.Modes[key] = AgentAsk
	if mode == "inherit" {
		delete(p.Modes, key)
	}
	if err := g.savePreferencesLocked(g.policy, p); err != nil {
		return err
	}
	delete(g.conversations, key)
	if mode == AgentAuto || mode == AgentFull {
		if g.conversations == nil {
			g.conversations = make(map[string]ConversationAccess)
		}
		g.conversations[key] = ConversationAccess{Mode: mode, Target: target}
	}
	return nil
}

func (g *Guardian) replaceSecurityPolicyLocked(p GuardianPolicy, prefs AgentPreferences) error {
	if err := g.savePreferencesLocked(p, prefs); err != nil {
		return err
	}
	g.securityRevision = g.agents.Revision
	clear(g.conversations)
	return nil
}
