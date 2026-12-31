package adapters

import (
	"bytes"
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

type acpReverseWire struct{ bytes.Buffer }

func (*acpReverseWire) Close() error { return nil }

type acpInteraction struct {
	wire    acpReverseWire
	worker  *acpWorker
	session *acpActiveSession
	pool    *ACPPool
	parsed  parsedTurnRequest
}

func newACPInteraction(tool string) *acpInteraction {
	c := &acpInteraction{pool: NewACPPool(nil), parsed: parsedTurnRequest{toolID: tool, runID: "run", scrub: testSecretScrubber}}
	c.session = &acpActiveSession{queue: agentio.NewBoundedQueue[acpQueuedItem](4), requests: map[string]acpPendingRequest{}}
	c.worker = &acpWorker{key: acpPoolKey{toolID: tool}, Client: agentio.NewClient("acp", &c.wire), routes: map[string]*acpActiveSession{"live": c.session}}
	c.session.worker = c.worker
	c.pool.active["s"] = c.session
	return c
}

func (c *acpInteraction) request(t *testing.T, method, params string) CanonicalEvent {
	t.Helper()
	c.wire.Reset()
	c.worker.dispatchLine(`{"jsonrpc":"2.0","id":"request","method":"` + method + `","params":` + params + `}`)
	var event CanonicalEvent
	if c.wire.Len() != 0 {
		return event
	}
	if c.session.queue.Len() != 1 {
		t.Fatal("unrouted request")
	}
	item, ok, err := c.session.queue.Pop(t.Context())
	if err != nil || !ok {
		t.Fatalf("missing request: %v", err)
	}
	c.parsed.sink = func(ev CanonicalEvent) { event = ev }
	handleACPEnvelope(item.env, c.session, &c.parsed, &acpTurnState{})
	return event
}

func (c *acpInteraction) result(t *testing.T, want string) {
	t.Helper()
	var response struct {
		ID     string
		Result any
	}
	var expected any
	if json.Unmarshal(c.wire.Bytes(), &response) != nil || response.ID != "request" || json.Unmarshal([]byte(want), &expected) != nil || !reflect.DeepEqual(response.Result, expected) {
		t.Fatalf("reply mismatch: %s, wanted %s", c.wire.String(), want)
	}
}

func TestACPQwenQuestions(t *testing.T) {
	const form = `{"sessionId":"live","toolCallId":"ask","mode":"form","requestedSchema":{"type":"object","properties":{
	"q0":{"title":"Target","description":"Where?\nLocal (Recommended): Private\nCloud: Shared","type":"string","oneOf":[{"const":"Local","title":"Local (Recommended)"},{"const":"Cloud","title":"Cloud"}]},
	"q1":{"title":"Tasks","type":"array","items":{"anyOf":[{"const":"Test"},{"const":"Build"}]}}},"required":["q0","q1"]}}`
	c := newACPInteraction("qwen")
	ev := c.request(t, "elicitation/create", form)
	if ev.Kind != EventUserInputNeeded || ev.UserInput == nil || len(ev.UserInput.Questions) != 2 {
		t.Fatal("missing questions")
	}
	q := ev.UserInput.Questions
	if q[0].Question != "Where?" || q[0].MultiSelect || len(q[0].Options) != 2 || q[0].Options[0].Label != "Local" || q[0].Options[1].Description != "Shared" || !q[1].MultiSelect || len(q[1].Options) != 2 {
		t.Fatalf("wrong schema: %+v", q)
	}
	id := ev.UserInput.RequestID
	if !errors.Is(c.pool.RespondApproval("s", id, "accept"), ErrInvalidRequest) {
		t.Fatal("answered a question as permission")
	}
	if err := c.pool.RespondUserInput("s", id, map[string][]string{"q0": {"Local"}, "q1": {"Test"}, "extra": {"ignored"}}); err != nil {
		t.Fatal(err)
	}
	c.result(t, `{"action":"accept","content":{"q0":"Local","q1":["Test"]}}`)
	next := c.request(t, "elicitation/create", form)
	if !errors.Is(c.pool.RespondUserInput("s", id, nil), ErrInvalidRequest) {
		t.Fatal("late reply reached a replacement request")
	}
	if err := c.pool.RespondUserInput("s", next.UserInput.RequestID, nil); err != nil {
		t.Fatal(err)
	}
	c.result(t, `{"action":"decline"}`)
}

func TestACPGrokQuestions(t *testing.T) {
	const body = `{"sessionId":"live","toolCallId":"ask","questions":[{"question":"Review?","multiSelect":true,"options":[{"label":"Code"},{"label":"Docs"}]},{"question":"Other?","options":[{"label":"Default"}]}]}`
	c := newACPInteraction("grok")
	ev := c.request(t, "_"+grokAskUser, `{"method":"x.ai/ask_user_question","params":`+body+`}`)
	if ev.UserInput == nil || len(ev.UserInput.Questions) != 2 || !ev.UserInput.Questions[0].MultiSelect || !ev.UserInput.Questions[1].AllowOther {
		t.Fatal("did not expose Grok questions")
	}
	if err := c.pool.RespondUserInput("s", ev.UserInput.RequestID, map[string][]string{"q0": {"Code", "Docs"}, "q1": {"Tomorrow"}}); err != nil {
		t.Fatal(err)
	}
	c.result(t, `{"outcome":"accepted","answers":{"Review?":["Code","Docs"],"Other?":["Other"]},"annotations":{"Other?":{"notes":"Tomorrow"}}}`)
	ev = c.request(t, grokAskUser, body)
	if err := c.pool.RespondUserInput("s", ev.UserInput.RequestID, nil); err != nil {
		t.Fatal(err)
	}
	c.result(t, `{"outcome":"cancelled"}`)
	ev = c.request(t, grokElicit, `{"sessionId":"live","mode":"form","message":"Choose","requestedSchema":{"properties":{"option":{"type":"string","enum":["A","B"]}}}}`)
	if err := c.pool.RespondUserInput("s", ev.UserInput.RequestID, map[string][]string{"option": {"A"}}); err != nil {
		t.Fatal(err)
	}
	c.result(t, `{"outcome":"accept","content":{"option":"A"}}`)
	c.request(t, grokElicit, `{"sessionId":"live","mode":"url","url":"https://example.org"}`)
	c.result(t, `{"outcome":"decline"}`)
}

func TestACPGrokPlanApproval(t *testing.T) {
	c := newACPInteraction("grok")
	for _, test := range []struct{ decision, want string }{{"decline", "cancelled"}, {"accept", "approved"}} {
		ev := c.request(t, "_"+grokExitPlan, `{"method":"x.ai/exit_plan_mode","params":{"sessionId":"live","toolCallId":"plan","planContent":"Check sk-secret-1234"}}`)
		if ev.Approval == nil || ev.Approval.Kind != "exit_plan" || ev.Approval.Target != "Check [REDACTED]" {
			t.Fatal("missing scoped plan approval")
		}
		if !errors.Is(c.pool.RespondUserInput("s", ev.Approval.RequestID, nil), ErrInvalidRequest) {
			t.Fatal("answered plan approval as free text")
		}
		if err := c.pool.RespondApproval("s", ev.Approval.RequestID, test.decision); err != nil {
			t.Fatal(err)
		}
		c.result(t, `{"outcome":"`+test.want+`"}`)
	}
	c.request(t, grokExitPlan, `{"sessionId":"live","toolCallId":"none"}`)
	c.result(t, `{"outcome":"cancelled"}`)
	c.request(t, "_"+grokExitPlan, `{"method":"x.ai/ask_user_question","params":{"sessionId":"live"}}`)
	if !bytes.Contains(c.wire.Bytes(), []byte("-32602")) || len(c.session.requests) != 0 {
		t.Fatal("mismatched extension was routed")
	}
	other := newACPInteraction("dsh")
	other.request(t, grokAskUser, `{"sessionId":"live","questions":[{"question":"Other agent?"}]}`)
	if !bytes.Contains(other.wire.Bytes(), []byte("-32601")) || len(other.session.requests) != 0 {
		t.Fatal("extension reached the wrong agent")
	}
}

func TestACPQwenPlanKeepsManualApproval(t *testing.T) {
	const body = `{"sessionId":"live","toolCall":{"toolCallId":"plan","kind":"other","title":"Exit plan","content":[{"type":"content","content":{"type":"text","text":"Check sk-secret-1234"}}]},"options":[{"optionId":"yolo","kind":"allow_always"},{"optionId":"acceptEdits","kind":"allow_always"},{"optionId":"default","kind":"allow_once"},{"optionId":"plan","kind":"reject_once"}]}`
	c := newACPInteraction("qwen")
	for _, test := range []struct{ decision, option string }{{"accept", "default"}, {"acceptForSession", "default"}, {"decline", "plan"}} {
		ev := c.request(t, "session/request_permission", body)
		if ev.Approval == nil || ev.Approval.Kind != "exit_plan" || ev.Approval.Target != "Check [REDACTED]" {
			t.Fatal("plan content not presented for review")
		}
		if err := c.pool.RespondApproval("s", ev.Approval.RequestID, test.decision); err != nil {
			t.Fatal(err)
		}
		c.result(t, `{"outcome":{"outcome":"selected","optionId":"`+test.option+`"}}`)
	}
}

func TestACPProviderToolDetails(t *testing.T) {
	for _, key := range []string{"path", "filePath", "file_path"} {
		env := acpPermissionParams{ToolCall: &acpPermToolCall{ToolCallID: "call", Title: "Command", RawInput: json.RawMessage(`{"command":"echo example","` + key + `":"/work/test"}`)}}
		prompt := (&parsedTurnRequest{toolID: "qwen", scrub: identityScrub}).acpPermissionPrompt(env, &acpTurnState{})
		if prompt.Target != "echo example" || prompt.ImpactScope != "/work/test" {
			t.Fatal("missing target")
		}
	}
}
