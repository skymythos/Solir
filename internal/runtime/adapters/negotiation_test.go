package adapters

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

func mockACPConfig() {
	in := bufio.NewScanner(os.Stdin)
	method := os.Getenv("SOLIR_MOCK_RECOVERY")
	var calls []string
	for in.Scan() {
		var env agentio.Envelope
		if json.Unmarshal(in.Bytes(), &env) != nil {
			return
		}
		calls = append(calls, env.Method)
		var result any = map[string]string{}
		switch env.Method {
		case "initialize":
			if !strings.Contains(string(env.Params), `"form":{}`) {
				return
			}
			caps := map[string]any{"loadSession": method != "", "promptCapabilities": map[string]bool{"image": method != ""}}
			if method == "session/resume" {
				caps["sessionCapabilities"] = map[string]any{"resume": map[string]any{}}
			}
			result = map[string]any{"agentCapabilities": caps, "protocolVersion": 1}
		case "session/new", "session/resume", "session/load":
			result = mockACPSession(env, method)
		case "session/set_config_option":
			var cfg struct{ ConfigID, Value string }
			if json.Unmarshal(env.Params, &cfg) != nil {
				return
			}
			calls = append(calls, cfg.ConfigID+"="+cfg.Value)
		case "session/prompt":
			calls = append(calls, string(env.Params))
			writeMockLine(json.RawMessage(`{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"acp-thread","update":{"sessionUpdate":"config_option_update","configOptions":[]}}}`))
			result = map[string]string{"text": strings.Join(calls, " "), "stopReason": "end_turn"}
		default:
			return
		}
		writeMockLine(agentio.Response{JSONRPC: "2.0", ID: env.ID, Result: result})
	}
}

func mockACPSession(env agentio.Envelope, method string) any {
	out := map[string]any{"configOptions": json.RawMessage(`[
 {"type":"boolean","id":"speed","currentValue":true},
 {"type":"select","category":"model","id":"engine","currentValue":"base","options":[{"group":"engine","options":[{"value":"advanced"}]}]},
 {"category":"thought_level","id":"thinking","options":[{"value":"high"}]},
 {"category":"mode","id":"behavior","options":[{"value":"plan"},{"value":"build"}],"currentValue":"build"}]`)}
	if env.Method == "session/new" {
		out["sessionId"] = "acp-thread"
		return out
	}
	if env.Method != method || !strings.Contains(string(env.Params), `"sessionId":"acp-thread"`) {
		return map[string]string{"sessionId": "wrong"}
	}
	writeMockLine(json.RawMessage(`{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"acp-thread","update":{"sessionUpdate":"agent_message_chunk","text":"old-message"}}}`))
	return out
}

func TestACPNegotiationAndColdResume(t *testing.T) {
	for _, row := range []struct{ tool, method string }{{"agy", "session/resume"}, {"gemini", "session/load"}, {"opencode", "session/resume"}, {"pi", ""}} {
		t.Run(row.tool, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
			defer cancel()
			d := newFakeDriver("acp_config")
			d.extraEnv = map[string]string{"SOLIR_MOCK_RECOVERY": row.method}
			r := NewRouter(d)
			t.Cleanup(func() {
				if err := r.Close(); err != nil {
					t.Error(err)
				}
			})
			req := TurnRequest{SessionID: "s", ToolID: row.tool, RunID: "r", BinaryPath: "/bin/" + row.tool, WorkDir: t.TempDir(), Thread: &ThreadReference{Account: "A"}, Prompt: "full-history", ResumePrompt: "increment", Model: "advanced", Effort: "high", CollaborationMode: "plan"}
			var before *SessionOptions
			result, err := r.RunTurn(ctx, req, func(ev CanonicalEvent) {
				if ev.Kind == EventCapabilitiesChanged && before == nil {
					c, _ := r.SessionCapabilities(row.tool, "s")
					before = c.Options
				}
			})
			if before == nil || !slices.Equal(before.Models, []string{"advanced"}) || before.CurrentEffort != "high" {
				t.Fatalf("negotiation lost: %+v", before)
			}
			if err != nil || result.Thread == nil {
				t.Fatalf("first: %v %+v", err, result)
			}
			for _, part := range []string{"session/new", "engine=advanced", "thinking=high", "behavior=plan", "full-history"} {
				if !strings.Contains(result.Text, part) {
					t.Fatalf("missing %s in %s", part, result.Text)
				}
			}
			caps, ok := r.SessionCapabilities(row.tool, "s")
			if !ok || caps.NegotiatesImageInput || caps.Plan != Unsupported || (caps.ImageInput == Native) != (row.method != "") || (caps.PersistentThreads == Native) != (row.method != "") {
				t.Fatalf("incorrect snapshot %+v", caps)
			}
			if _, ok := r.SessionCapabilities(row.tool, "t"); ok {
				t.Fatal("cross-session projection")
			}
			req.Thread = result.Thread
			req.RunID = "next"
			if _, err = r.RunTurn(ctx, req, nil); !errors.Is(err, ErrSessionConfiguration) {
				t.Fatalf("removed mode: %v", err)
			}
			r.DropSession("s")
			if _, ok := r.SessionCapabilities(row.tool, "s"); ok {
				t.Fatal("stale projected options")
			}
			req.WorkerIsolationKey = "replacement"
			resumed, err := r.RunTurn(ctx, req, nil)
			if err != nil || strings.Contains(resumed.Text, "old-message") {
				t.Fatalf("resume: %v %+v", err, resumed)
			}
			if row.method == "" && (!strings.Contains(resumed.Text, "session/new") || strings.Contains(resumed.Text, "increment")) {
				t.Fatal(resumed.Text)
			}
			if row.method != "" && (!strings.Contains(resumed.Text, row.method) || !strings.Contains(resumed.Text, "increment") || strings.Contains(resumed.Text, "full-history")) {
				t.Fatal(resumed.Text)
			}
		})
	}
}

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

func TestACPPendingReplyTypes(t *testing.T) {
	s := &acpActiveSession{requests: make(map[string]acpPendingRequest)}
	pending := acpPendingRequest{rpcID: json.RawMessage("1"), input: func(map[string][]string) any { return nil }}
	if !s.recordPendingRequest("x", pending) || s.recordPendingRequest("x", acpPendingRequest{rpcID: json.RawMessage("2"), approval: func(string) any { return nil }}) {
		t.Fatal("request overwritten")
	}
	if _, ok := s.popPendingRequest("x", false); ok {
		t.Fatal("accepted approval for question")
	}
	if reply, ok := s.popPendingRequest("x", true); !ok || string(reply.rpcID) != "1" {
		t.Fatal("question lost")
	}
	if _, ok := s.popPendingRequest("x", true); ok {
		t.Fatal("replayed question")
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

func TestEmbeddedAppsAcrossAdapters(t *testing.T) {
	raw := json.RawMessage(`[{"type":"resource","resource":{"uri":"ui://app/card","mimeType":"text/html;profile=mcp-app","text":"<article>sk-secret-1234</article>"}}]`)
	for _, provider := range []MCPAppProvider{NewClaudeAdapter(nil), NewACPPool(nil)} {
		p := &parsedTurnRequest{apps: provider, scrub: testSecretScrubber}
		ev := CanonicalEvent{}
		p.attachEmbeddedApp(&ev, nil, raw)
		if ev.ToolKind != "mcp_app" || len(ev.ToolAttachment) == 0 || strings.Contains(string(ev.ToolAttachment), "sk-secret-1234") {
			t.Fatal("unsafe embedded application")
		}
		ev = CanonicalEvent{IsError: true}
		p.attachEmbeddedApp(&ev, nil, raw)
		if ev.ToolAttachment != nil {
			t.Fatal("rendered failed tool")
		}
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

func TestACPDetachedSessionCannotBeRebound(t *testing.T) {
	fixture := newACPInteraction("qwen")
	w := fixture.worker
	w.sessionMeta = make(map[string]*acpSessionMeta)
	old := &acpSessionMeta{toolID: "qwen", acpSessionID: "old"}
	req := &parsedTurnRequest{toolID: "qwen", sessionID: "s"}
	if live, err := w.configureSessionOptions(t.Context(), old, req); err == nil || live != nil || len(w.sessionMeta) != 0 || fixture.wire.Len() != 0 {
		t.Fatalf("configuration rebound a detached session: %v %v", live, err)
	}
	w.sessionMeta["s"] = &acpSessionMeta{acpSessionID: "new"}
	if w.markPrompted("s", old) || w.markPrompted("s", &acpSessionMeta{acpSessionID: "new", generation: 1}) {
		t.Fatal("late prompt accepted")
	}
	if live := w.sessionMeta["s"]; live == nil || live.acpSessionID != "new" || live.prompted {
		t.Fatal("new session lost context")
	}
}

func TestACPModelReplyReplacesEfforts(t *testing.T) {
	m := &acpSessionMeta{}
	err := m.applyOptionReply(json.RawMessage(`{"configOptions":[{"id":"m","category":"model","currentValue":"next"},{"id":"thinking","category":"thought_level","options":[{"value":"deep"}]}]}`), "model", "next")
	if err != nil || !slices.Equal(m.publicOptions().EffortLevels, []string{"deep"}) {
		t.Fatalf("stale effort: %v", err)
	}
	if err := m.applyOptionReply(json.RawMessage(`{"configOptions":[]}`), "model", "next"); err == nil {
		t.Fatal("unapplied model accepted")
	}
}
