package adapters

import (
	"strings"
	"testing"
)

func TestCodexColdContinuation(t *testing.T) {
	dir := t.TempDir()
	start := func(ref *CodexReference) (TurnResult, error) {
		t.Helper()
		a := NewCodexAppServerAdapter(newFakeDriver("codex_appserver"))
		defer func() {
			if err := a.Close(); err != nil {
				t.Error(err)
			}
		}()
		return a.RunTurn(t.Context(), TurnRequest{SessionID: "cold", RunID: "test", ToolID: "codex", BinaryPath: "/bin/codex", WorkDir: dir, Prompt: "quick:with history", ResumePrompt: "quick:once", Codex: ref}, nil)
	}
	initial, err := start(&CodexReference{})
	if err != nil || initial.Codex == nil || initial.Codex.Account == "" || initial.Text != "with history" {
		t.Fatalf("start: %+v %v", initial, err)
	}
	next, err := start(initial.Codex)
	if err != nil || next.Codex == nil || next.Text != "once" || next.Codex.ThreadID != initial.Codex.ThreadID {
		t.Fatalf("resume: %+v %v", next, err)
	}
	fork := *next.Codex
	fork.Fork = true
	child, err := start(&fork)
	if err != nil || child.Codex == nil || child.Text != "once" || child.Codex.ThreadID != "thr-fork" {
		t.Fatalf("fork: %+v %v", child, err)
	}
	bad := *initial.Codex
	bad.TurnID = "stale"
	if _, err := start(&bad); err == nil || !strings.Contains(err.Error(), "no longer matches") {
		t.Errorf("advanced history accepted: %v", err)
	}
	bad.Account = "different"
	if _, err := start(&bad); err == nil || !strings.Contains(err.Error(), "could not be verified") {
		t.Errorf("account changed: %v", err)
	}
}
