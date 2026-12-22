package auth

import "testing"

func TestAgentPermissionLifetime(t *testing.T) {
	home, trust, g := openTestGuardian(t)
	if g.Preferences().Mode("codex", "a") != AgentAuto || g.Preferences().Mode("unknown", "a") != AgentAsk {
		t.Fatal("unexpected defaults")
	}
	if err := g.UpdatePermission("codex", "", AgentFull, 0, false); err == nil {
		t.Fatal("accepted unconfirmed full access")
	}
	if err := g.UpdatePermission("codex", "", AgentFull, 0, true); err != nil {
		t.Fatal(err)
	}
	if err := g.UpdatePermission("agy", "", AgentAsk, 0, false); err == nil {
		t.Fatal("accepted stale change")
	}
	if err := g.UpdatePermission("codex", "a", AgentAuto, 1, true); err == nil {
		t.Fatal("accepted conversation elevation")
	}
	if err := g.UpdatePermission("codex", "a", AgentAsk, 1, false); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenGuardian(home, trust)
	if err != nil {
		t.Fatal(err)
	}
	p := reopened.Preferences()
	if p.Mode("codex", "a") != AgentAsk || p.Mode("codex", "b") != AgentFull || p.Mode("agy", "a") != AgentAuto {
		t.Fatal("settings leaked between agents or sessions")
	}
	if err := reopened.UpdatePermission("codex", "a", "inherit", p.Revision, false); err != nil {
		t.Fatal(err)
	}
	if reopened.Preferences().Mode("codex", "a") != AgentFull {
		t.Fatal("reset failed")
	}
	if err := reopened.SetPolicy(GuardianPolicy{}); err != nil {
		t.Fatal(err)
	}
	if reopened.Preferences().Mode("agy", "a") != AgentAsk {
		t.Fatal("disabled guardian elevated to Auto")
	}
}

func TestAgentPermissionDoesNotOverrideBoundaries(t *testing.T) {
	_, _, g := openTestGuardian(t)
	for _, input := range []GuardianActionInput{
		{AgentMode: AgentAsk, WorkspaceBound: true, ActionKind: "workspace_write"},
		{AgentMode: AgentAuto, ActionKind: "workspace_write"},
		{AgentMode: AgentFull, ActionKind: "workspace_write", WorkspaceBound: true, ProtectedPath: true},
		{AgentMode: AgentFull, ActionKind: "command_execution", WorkspaceBound: true, Destructive: true},
		{AgentMode: AgentFull, ActionKind: "workspace_write", WorkspaceBound: true, Transport: "paired-p2p"},
		{AgentMode: AgentAsk, ActionKind: "execute", Transport: "unix-socket", DelegatedDispatch: true},
	} {
		r, err := g.Evaluate(input)
		if err != nil || r.Decision == GuardianAllowLowRisk {
			t.Fatalf("boundary failed for %+v: %v", input, err)
		}
	}
}
