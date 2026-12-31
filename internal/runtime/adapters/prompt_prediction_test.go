package adapters

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"testing/synctest"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

func mockClaudePrediction() {
	if !bufio.NewScanner(os.Stdin).Scan() {
		os.Exit(8)
	}
	const sid = "claude-sid-42"
	writeMockLine(map[string]string{"type": "system", "subtype": "init", "session_id": sid})
	send := func(session, text string) {
		writeMockLine(map[string]string{"type": "prompt_suggestion", "session_id": session, "uuid": "event", "suggestion": text})
	}
	send(sid, "Before the response")
	writeMockLine(map[string]string{"type": "result", "session_id": sid, "result": "ready"})
	send("someone-else", "Another session")
	send(sid, "Run the tests")
	send(sid, "A duplicate")
}

func mockCodexPrediction(env agentio.Envelope) {
	var p struct {
		ThreadID       string `json:"threadId"`
		ExpectedTurnID string `json:"expectedTurnId"`
		Prompt         string `json:"prompt"`
		DisableMCP     bool   `json:"disableMcp"`
		ThreadSource   string `json:"threadSource"`
		TurnTrigger    string `json:"turnTrigger"`
	}
	if json.Unmarshal(env.Params, &p) != nil || p.ThreadID != "thr-100" || p.ExpectedTurnID != "trn-200" || !p.DisableMCP || p.ThreadSource != "composer_predictions" || p.TurnTrigger != p.ThreadSource || p.Prompt != predictionPrompt {
		os.Exit(9)
	}
	writeMockLine(agentio.Response{JSONRPC: "2.0", ID: env.ID, Result: map[string]string{"sourceTurnId": "trn-200", "responseId": "sample-1", "text": `{"suggestion":"Run the tests"}`}})
}

func TestNativePromptPrediction(t *testing.T) {
	for _, tool := range []string{"codex", "claude"} {
		t.Run(tool, func(t *testing.T) {
			testPrediction(t, tool, &ThreadReference{})
		})
	}
}

func TestCodexCoordinatorPrediction(t *testing.T) {
	testPrediction(t, "codex", nil)
}

func testPrediction(t *testing.T, tool string, ref *ThreadReference) {
	mode := "codex_appserver"
	if tool == "claude" {
		mode = "claude_prediction"
	}
	d := newFakeDriver(mode)
	var a StructuredAdapter = NewCodexAppServerAdapter(d)
	if tool == "claude" {
		a = NewClaudeAdapter(d)
	}
	defer func() {
		if err := a.Close(); err != nil {
			t.Error(err)
		}
	}()
	request := TurnRequest{ToolID: tool, SessionID: "session", RunID: "source", BinaryPath: "/bin/" + tool, WorkDir: t.TempDir(), Prompt: "quick:ready", Thread: ref, Prediction: PredictionNative}
	var body strings.Builder
	result, err := a.RunTurn(t.Context(), request, func(ev CanonicalEvent) { body.WriteString(ev.Text) })
	if err != nil || result.Predict == nil || result.Text != "ready" || strings.Contains(body.String(), "tests") {
		t.Fatalf("unexpected suggestion in main response %q, %q, %v", result.Text, body.String(), err)
	}
	if ref == nil {
		codex := a.(*CodexAppServerAdapter)
		w, _ := codex.lookupThreadWorker(request.SessionID)
		if w == nil || result.Thread != nil || w.processOwner(request.SessionID).account != "" {
			t.Fatal("transient coordinator acquired a persistent thread or process authority")
		}
	}
	if tool == "claude" && !slices.Contains(d.lastSpec().Args, "--prompt-suggestions") {
		t.Fatal("missing native flag")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err = result.Predict(ctx); err == nil {
		t.Fatal("read a cancelled prediction")
	}
	text, err := result.Predict(t.Context())
	if err != nil || text != "Run the tests" || d.prepareCount() != 1 {
		t.Fatalf("prediction %q, launches %d, err %v", text, d.prepareCount(), err)
	}
	a.DropSession("session")
	if _, err = result.Predict(t.Context()); !errors.Is(err, ErrSessionNotActive) {
		t.Fatalf("survived session drop: %v", err)
	}
}

func TestCodexPredictionUsesSourceScrubber(t *testing.T) {
	a := NewCodexAppServerAdapter(newFakeDriver("codex_appserver"))
	t.Cleanup(func() {
		if err := a.Close(); err != nil {
			t.Error(err)
		}
	})
	req := TurnRequest{
		ToolID: "codex", BinaryPath: "/bin/codex", WorkDir: t.TempDir(), SessionID: "shared", RunID: "source",
		Prompt: "quick:ready", Thread: &ThreadReference{}, Prediction: PredictionNative,
		ScrubFunc: func(text string) string { return strings.ReplaceAll(text, "tests", "checks") },
	}
	result, err := a.RunTurn(t.Context(), req, nil)
	if err != nil || result.Predict == nil {
		t.Fatalf("missing prediction, err %v", err)
	}
	w, threadID := a.lookupThreadWorker(req.SessionID)
	if w == nil || result.Thread == nil || threadID != result.Thread.ThreadID {
		t.Fatal("missing worker for the prediction source thread")
	}
	w.setScrub(identityScrub)
	if text, err := result.Predict(t.Context()); err != nil || text != "Run the checks" {
		t.Fatalf("prediction used a different turn's scrubber: %q, %v", text, err)
	}
	if err := a.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := result.Predict(t.Context()); !errors.Is(err, ErrSessionNotActive) {
		t.Fatalf("prediction survived worker shutdown: %v", err)
	}
}

func TestPredictionPayloadGuard(t *testing.T) {
	for _, text := range []string{"/plan", "!echo", "line\nbreak", " \t ", strings.Repeat("a", 241), "hidden\u202emarks"} {
		if predictionText(text) != "" {
			t.Fatal("unsafe input accepted")
		}
	}
	for _, raw := range []string{`{"text":"{}"}`, `{"sourceTurnId":"prior","text":"{\"suggestion\":\"late\"}"}`, `{"sourceTurnId":"now","text":"[]"}`} {
		if s, err := parseSample([]byte(raw), "now"); err == nil || s != "" {
			t.Fatal("accepted stale or invalid sample")
		}
	}
	for _, raw := range []string{`{"sourceTurnId":"now","text":null}`, `{"sourceTurnId":"now","text":"{\"suggestion\":null}"}`} {
		if s, err := parseSample([]byte(raw), "now"); err != nil || s != "" {
			t.Fatal("expected abstention")
		}
	}
	for _, mode := range []string{"default", "plan"} {
		var prediction PredictionMode
		if mode == "plan" {
			prediction = PredictionNative
		}
		turn, err := parseTurnRequest(TurnRequest{SessionID: "test", BinaryPath: "/bin/claude", ToolID: "claude", Prompt: "hello", CollaborationMode: mode, Prediction: prediction}, nil)
		if err != nil || slices.Contains(buildClaudeArgs(&turn, true, ""), "--prompt-suggestions") {
			t.Fatalf("unexpected option, %v", err)
		}
	}
}

func TestCodexPredictionOptions(t *testing.T) {
	ref := ThreadReference{ThreadID: "thread", TurnID: "turn"}
	if _, present := predictionParams(ref, PredictionNative)["interruptOnCancel"]; present {
		t.Fatal("sent an unknown option to an older runtime")
	}
	if predictionParams(ref, PredictionInterruptible)["interruptOnCancel"] != true {
		t.Fatal("omitted native interruption")
	}
}

func TestCodexCancelPrediction(t *testing.T) {
	r, stdin := io.Pipe()
	t.Cleanup(func() {
		if err := errors.Join(r.Close(), stdin.Close()); err != nil {
			t.Error(err)
		}
	})
	w := &codexWorker{Client: agentio.NewClient("codex", stdin)}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := w.samplePrediction(ctx, ThreadReference{ThreadID: "thread", TurnID: "turn"}, PredictionInterruptible)
		done <- err
	}()
	decoder := json.NewDecoder(r)
	var sample struct {
		Method string
		ID     int64
	}
	if err := decoder.Decode(&sample); err != nil || sample.Method != "thread/sample" || sample.ID == 0 {
		t.Fatalf("sample %+v, err %v", sample, err)
	}
	cancel()
	var stop struct {
		ID     int64
		Method string
		Params struct{ RequestID int64 }
	}
	if err := decoder.Decode(&stop); err != nil || stop.Method != "thread/sample/cancel" || stop.Params.RequestID != sample.ID {
		t.Fatalf("cancel %+v, err %v", stop, err)
	}
	w.dispatchLine([]byte(`{"id":` + strconv.FormatInt(stop.ID, 10) + `,"result":{}}`))
	if err := <-done; !errors.Is(err, context.Canceled) || w.Pending() != 0 {
		t.Fatalf("sample err %v, pending %d", err, w.Pending())
	}
}

func TestClaudePredictionDeadlineKeepsAnswer(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, abort := context.WithCancelCause(t.Context())
		defer abort(nil)
		sess := &activeClaudeSession{expirePrediction: func() { abort(errClaudePredictionExpired) }}
		p := &parsedTurnRequest{prediction: PredictionNative, sink: noopSink, scrub: identityScrub}
		state := &claudeTurnState{}
		dispatchClaudeLine(`{"type":"result","result":"Answer","session_id":"one"}`, p, state, sess)
		dispatchClaudeLine(`{"type":"error","message":"Optional tail"}`, p, state, sess)
		<-ctx.Done()
		res, err := state.finishClaudeStream(ctx, p, nil, nil, context.Canceled)
		if err != nil || res.Text != "Answer" || state.suggestion != "" {
			t.Fatalf("prediction tail affected the main result %+v, %v", res, err)
		}
	})
}
