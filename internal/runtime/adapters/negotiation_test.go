package adapters

import (
	"bufio"
	"os"
	"slices"
	"strings"
	"testing"
)

const assistantCheckpoint = "3cde46de-aa3e-4955-9a6d-933966934abf"

func mockClaudeCheckpoint() {
	sc := bufio.NewScanner(os.Stdin)
	if !sc.Scan() {
		return
	}
	prompt := sc.Text()
	id := "native-a"
	if strings.Contains(os.Getenv("SOLIR_MOCK_ARGS"), "--fork-session") {
		id = "native-b"
	}
	writeMockLine(map[string]any{"type": "system", "subtype": "init", "session_id": id})
	writeMockLine(map[string]any{"type": "assistant", "uuid": assistantCheckpoint, "message": map[string]any{"content": []any{}}})
	writeMockLine(map[string]any{"type": "result", "is_error": strings.Contains(prompt, "fail"), "session_id": id, "result": prompt})
}

func TestClaudeRestartAndRollback(t *testing.T) {
	d := newFakeDriver("claude_checkpoint")
	req := TurnRequest{SessionID: "s", RunID: "r", ToolID: "claude", BinaryPath: "/bin/claude", WorkDir: t.TempDir(), Prompt: "full-history", ResumePrompt: "increment", Thread: &ThreadReference{Account: "profile"}}
	run := func() TurnResult {
		a := NewClaudeAdapter(d)
		defer func() {
			if err := a.Close(); err != nil {
				t.Error(err)
			}
		}()
		res, err := a.RunTurn(t.Context(), req, nil)
		if err != nil || res.Thread == nil || res.Thread.TurnID != assistantCheckpoint {
			t.Fatalf("checkpoint: %v %+v", err, res)
		}
		return res
	}
	first := run()
	req.Thread = first.Thread
	second := run()
	if !strings.Contains(second.Text, "increment") || strings.Contains(second.Text, "full-history") || !slices.Contains(d.lastSpec().Args, "--resume") {
		t.Fatal(second.Text)
	}
	req.Thread.Fork = true
	branch := run()
	if branch.Thread.ThreadID == first.Thread.ThreadID || !strings.Contains(strings.Join(d.lastSpec().Args, " "), "--fork-session --resume-session-at "+assistantCheckpoint) {
		t.Fatal("unsafe fork")
	}
	req.Thread.TurnID = "not-an-anchor"
	if !strings.Contains(run().Text, "full-history") || slices.Contains(d.lastSpec().Args, "--resume") {
		t.Fatal("unanchored rollback")
	}
	a := NewClaudeAdapter(d)
	req.Prompt = "fail"
	res, err := a.RunTurn(t.Context(), req, nil)
	if err == nil || res.Thread != nil || a.HasThread("s") {
		t.Fatal("failed turn retained")
	}
	if err := a.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestClaudeRequestsStayScoped(t *testing.T) {
	s := &activeClaudeSession{}
	var event CanonicalEvent
	parsed := &parsedTurnRequest{sink: func(ev CanonicalEvent) { event = ev }, scrub: testSecretScrubber}
	dispatchClaudeLine(`{"type":"control_request","request_id":"x","request":{"subtype":"elicitation","mode":"form","requested_schema":{"properties":{"region":{"enum":["east","west"]}}}}}`, parsed, &claudeTurnState{}, s)
	if event.UserInput == nil || event.UserInput.Questions[0].ID != "region" {
		t.Fatal("missing form")
	}
	if _, ok := s.takePendingControl("x", false); ok {
		t.Fatal("approved a question")
	}
	dispatchClaudeLine(`{"type":"control_cancel_request","request_id":"x"}`, parsed, &claudeTurnState{}, s)
	if _, ok := s.takePendingControl("x", true); ok {
		t.Fatal("answered cancelled question")
	}
}

func TestAPendingRunCannotBeReplaced(t *testing.T) {
	r := NewRouter(nil)
	a := NewClaudeAdapter(nil)
	if err := r.registerActive("s", a); err != nil {
		t.Fatal(err)
	}
	if err := r.registerActive("s", NewACPPool(nil)); err == nil || r.lookupActive("s") != a {
		t.Fatal("replaced running agent")
	}
	r.unregisterActive("s", a)
	if err := r.Close(); err != nil {
		t.Fatal(err)
	}
	s := &activeClaudeSession{}
	if !s.storePendingControl("x", claudePendingControl{question: true}) || s.storePendingControl("x", claudePendingControl{}) {
		t.Fatal("duplicate request replaced")
	}
}
