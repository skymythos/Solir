package adapters

import (
	"strings"
	"testing"
)

func TestCodexColdContinuation(t *testing.T) {
	dir := t.TempDir()
	start := func(ref *ThreadReference) (TurnResult, error) {
		t.Helper()
		a := NewCodexAppServerAdapter(newFakeDriver("codex_appserver"))
		defer func() {
			if err := a.Close(); err != nil {
				t.Error(err)
			}
		}()
		return a.RunTurn(t.Context(), TurnRequest{SessionID: "cold", RunID: "test", ToolID: "codex", BinaryPath: "/bin/codex", WorkDir: dir, Prompt: "quick:with history", ResumePrompt: "quick:once", Thread: ref}, nil)
	}
	initial, err := start(&ThreadReference{})
	if err != nil || initial.Thread == nil || initial.Thread.Account == "" || initial.Text != "with history" {
		t.Fatalf("start: %+v %v", initial, err)
	}
	next, err := start(initial.Thread)
	if err != nil || next.Thread == nil || next.Text != "once" || next.Thread.ThreadID != initial.Thread.ThreadID {
		t.Fatalf("resume: %+v %v", next, err)
	}
	fork := *next.Thread
	fork.Fork = true
	child, err := start(&fork)
	if err != nil || child.Thread == nil || child.Text != "once" || child.Thread.ThreadID != "thr-fork" {
		t.Fatalf("fork: %+v %v", child, err)
	}
	bad := *initial.Thread
	bad.TurnID = "stale"
	if _, err := start(&bad); err == nil || !strings.Contains(err.Error(), "no longer matches") {
		t.Errorf("advanced history accepted: %v", err)
	}
	bad.Account = "different"
	if _, err := start(&bad); err == nil || !strings.Contains(err.Error(), "could not be verified") {
		t.Errorf("account changed: %v", err)
	}
}
