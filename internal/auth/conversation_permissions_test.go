package auth

import "testing"

func TestConversationPermissionLifetime(t *testing.T) {
	home, trust, g := openTestGuardian(t)
	if err := g.savePreferencesLocked(g.Policy(), AgentPreferences{Modes: map[string]string{"codex": AgentFull}}); err != nil {
		t.Fatal(err)
	}
	expect := func(guardian *Guardian, tool, id, target, want string) {
		t.Helper()
		mode, _ := guardian.ConversationMode(tool, id, target)
		if mode != want {
			t.Fatalf("%s/%s permission %q, want %q", id, target, mode, want)
		}
	}
	expect(g, "codex", "one", "local", AgentAsk)
	for _, input := range []struct {
		tool, id  string
		revision  uint32
		confirmed bool
	}{
		{"codex", "one", 0, true}, {"codex", "one", 1, false}, {"unknown", "one", 1, true}, {"codex", "", 1, true}, {"codex", "bad:id", 1, true},
	} {
		if err := g.SetConversationMode(input.tool, input.id, "local", AgentFull, input.revision, input.confirmed); err == nil {
			t.Fatal("accepted invalid scope or confirmation")
		}
	}
	before := g.SecurityRevision()
	if err := g.SetConversationMode("codex", "one", "local", AgentFull, 1, true); err != nil {
		t.Fatal(err)
	}
	expect(g, "codex", "one", "local", AgentFull)
	expect(g, "codex", "two", "local", AgentAsk)
	expect(g, "codex", "one", "moved", AgentAsk)
	expect(g, "unsupported", "one", "local", AgentAsk)
	if g.SecurityRevision() != before {
		t.Fatal("new turn selection invalidated running turn")
	}
	reopened, err := OpenGuardian(home, trust, testRuntimes())
	if err != nil {
		t.Fatal(err)
	}
	expect(reopened, "codex", "one", "local", AgentAsk)
	if err := g.SetPolicy(g.Policy()); err != nil {
		t.Fatal(err)
	}
	expect(g, "codex", "one", "local", AgentAsk)
	if g.SecurityRevision() == before {
		t.Fatal("policy failed to revoke permission")
	}
}
