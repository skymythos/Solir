package auth

import "testing"

func TestAgentPermissionLifetime(t *testing.T) {
	home, trust, g := openTestGuardian(t)
	expect := func(current *Guardian, tool, id, want string) {
		t.Helper()
		got, _ := current.ConversationMode(tool, id, "local")
		if got != want {
			t.Fatalf("permission %q for %s/%s, expected %q", got, tool, id, want)
		}
	}
	expect(g, "codex", "a", AgentAuto)
	expect(g, "unknown", "a", AgentAsk)
	if err := g.SetConversationMode("codex", "a", "local", AgentAsk, 0, false); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenGuardian(home, trust, testRuntimes())
	if err != nil {
		t.Fatal(err)
	}
	expect(reopened, "codex", "a", AgentAsk)
	expect(reopened, "codex", "b", AgentAuto)
	expect(reopened, "agy", "a", AgentAuto)
	if err := reopened.SetConversationMode("codex", "a", "local", "inherit", 1, false); err != nil {
		t.Fatal(err)
	}
	expect(reopened, "codex", "a", AgentAuto)
	if err := reopened.SetPolicy(GuardianPolicy{}); err != nil {
		t.Fatal(err)
	}
	expect(reopened, "agy", "a", AgentAsk)
}

func testRuntimes() []string {
	return []string{"codex", "agy", "claude"}
}

type testRuntimeDecision bool

func (d testRuntimeDecision) Allows(string, string) bool { return bool(d) }

func TestAgentPermissionDoesNotOverrideBoundaries(t *testing.T) {
	_, _, g := openTestGuardian(t)
	for _, input := range []GuardianActionInput{
		{Runtime: testRuntimeDecision(false), ActionKind: "workspace_write", Transport: "unix-socket"},
		{Runtime: testRuntimeDecision(true), ActionKind: "workspace_write"},
		{Runtime: testRuntimeDecision(true), ActionKind: "workspace_write", Transport: "unix-socket", ProtectedPath: true},
		{Runtime: testRuntimeDecision(true), ActionKind: "command_execution", Transport: "unix-socket", Destructive: true},
		{Runtime: testRuntimeDecision(true), ActionKind: "workspace_write", Transport: "paired-p2p"},
		{Runtime: testRuntimeDecision(false), ActionKind: "execute", Transport: "unix-socket"},
	} {
		r, err := g.Evaluate(input)
		if err != nil || r.Decision == GuardianAllowLowRisk {
			t.Fatalf("boundary failed for %+v: %v", input, err)
		}
	}
}

func TestRuntimeRosterIsFrozenAndDefaultsClosed(t *testing.T) {
	home, trust, _ := openTestGuardian(t)
	roster := []string{"one"}
	g, err := OpenGuardian(home, trust, roster)
	if err != nil {
		t.Fatal(err)
	}
	roster[0] = "other"
	for name, want := range map[string]string{"one": AgentAuto, "other": AgentAsk, "codex": AgentAsk} {
		if got, _ := g.ConversationMode(name, "session", "scope"); got != want {
			t.Fatalf("unexpected mode for %s: %s", name, got)
		}
	}
	if err := g.SetConversationMode("other", "session", "scope", AgentFull, 0, true); err == nil {
		t.Fatal("registered a runtime outside the frozen roster")
	}
}

func TestRetiredRuntimeIsNotAdvertised(t *testing.T) {
	home, trust, g := openTestGuardian(t)
	if err := g.SetConversationMode("claude", "old", "local", AgentFull, 0, true); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenGuardian(home, trust, []string{"codex", "agy"})
	if err != nil {
		t.Fatal(err)
	}
	prefs, choices := reopened.ConversationPreferences()
	if len(prefs.Modes) != 2 || len(choices) != 0 || prefs.Modes["codex"] != AgentAuto || prefs.Modes["agy"] != AgentAuto {
		t.Fatalf("unexpected permission roster: %+v", prefs.Modes)
	}
	if got, _ := reopened.ConversationMode("claude", "old", "local"); got != AgentAsk {
		t.Fatal("retired grant still usable")
	}
}
