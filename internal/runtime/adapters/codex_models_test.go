package adapters

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

func mockCodexModels() {
	scanner := bufio.NewScanner(os.Stdin)
	var m modelFixture
	m.mode = os.Getenv("SOLIR_MOCK_CATALOG")
	for scanner.Scan() {
		var env agentio.Envelope
		if json.Unmarshal(scanner.Bytes(), &env) != nil {
			os.Exit(21)
		}
		m.reply(env)
	}
}

type modelFixture struct {
	mode                           string
	threads, turns, pages, lookups int
}

func (m *modelFixture) reply(env agentio.Envelope) {
	if m.mode == "notify-"+env.Method {
		writeMockLine(agentio.Notification{Method: "account/updated", Params: struct{}{}})
	}
	switch env.Method {
	case "model/list":
		m.pages++
		if m.pages == 1 {
			m.startupNotification()
		}
		if m.pages > 2 && m.mode == "removed" {
			writeMockLine(agentio.Response{ID: env.ID, Result: json.RawMessage(`{"data":[{"model":"gamma","isDefault":true,"defaultReasoningEffort":"medium","supportedReasoningEfforts":[{"reasoningEffort":"medium"}]}]}`)})
			return
		}
		if m.pages > 2 && m.mode == "lost" {
			writeMockLine(agentio.Response{ID: env.ID, Error: &agentio.RPCError{Code: -32601, Message: "unavailable"}})
			return
		}
		mockCodexModelPage(env, m.mode)
	case "accountSession/list":
		m.lookups++
		if m.mode == "startup-switch" && m.pages > 0 {
			writeMockLine(agentio.Response{ID: env.ID, Result: json.RawMessage(`{"activeSessionId":"a","sessions":[{"sessionId":"a","isActive":true,"userId":"actor","selectedWorkspaceAccountId":"other"}]}`)})
			return
		}
		if m.unbound() {
			writeMockLine(agentio.Response{ID: env.ID, Result: map[string]string{"activeSessionId": ""}})
			return
		}
		handleMockCodexMethod(env, &m.threads)
	case "config/read":
		config := `{"config":{"model":"beta","model_reasoning_effort":"xhigh"}}`
		if m.mode == "recommend" || m.mode == "unavailable-empty" {
			config = `{"config":{}}`
		}
		if m.mode == "auto-config" {
			config = `{"config":{"model":"auto"}}`
		}
		if m.mode == "obsolete" {
			config = `{"config":{"model":"removed"}}`
		}
		writeMockLine(agentio.Response{ID: env.ID, Result: json.RawMessage(config)})
	case "turn/start":
		m.turns++
		if path := os.Getenv("SOLIR_TURN_ATTEMPT"); path != "" {
			if err := os.WriteFile(path, []byte("sent"), 0600); err != nil {
				os.Exit(25)
			}
		}
		mockCodexModelTurn(env, m.turns, m.pages)
	default:
		handleMockCodexMethod(env, &m.threads)
	}
}

func (m *modelFixture) startupNotification() {
	switch m.mode {
	case "startup", "startup-switch":
		writeMockLine(agentio.Notification{Method: codexAccountUpdated, Params: struct{}{}})
	case "startup-models":
		writeMockLine(agentio.Notification{Method: codexModelListChanged, Params: struct{}{}})
	}
}

func (m *modelFixture) unbound() bool {
	switch m.mode {
	case "missing":
		return true
	case "switch":
		return m.pages > 0
	case "silent-switch":
		return m.lookups >= 3
	case "silent-login":
		return m.lookups == 1
	}
	return false
}

func mockCodexModelPage(env agentio.Envelope, mode string) {
	var p codexModelListParams
	if json.Unmarshal(env.Params, &p) != nil || p.IncludeHidden || p.Limit <= 0 {
		os.Exit(22)
	}
	if mode == "unavailable" || mode == "unavailable-empty" {
		writeMockLine(agentio.Response{ID: env.ID, Error: &agentio.RPCError{Code: -32601, Message: "unsupported"}})
		return
	}
	page := `{"data":[{"id":"internal-a","model":"alpha","displayName":"Alpha Pro","isDefault":true,"defaultReasoningEffort":"low","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"low"}]},{"model":"hidden","hidden":true},{"model":"bad name"},{"model":"malformed","supportedReasoningEfforts":[{"reasoningEffort":"-unsound"}]},{"model":42},{"model":"auto"}],"nextCursor":"second"}`
	if p.Cursor == "second" && mode != "cycle" {
		page = `{"data":[{"model":"alpha"},{"model":"beta","defaultReasoningEffort":"unknown","supportedReasoningEfforts":[{"reasoningEffort":"high"},{"reasoningEffort":"xhigh"},{"reasoningEffort":"-invalid"}]}],"nextCursor":null}`
	}
	if mode == "fixed" && p.Cursor == "second" {
		page = `{"data":[{"model":"fixed","supportedReasoningEfforts":[]}]}`
	}
	if mode == "invalid" {
		page = `{"data":[null,{"model":"-unsafe"},{"id":"missing-wire-model"}]}`
	}
	writeMockLine(agentio.Response{ID: env.ID, Result: json.RawMessage(page)})
}

func mockCodexModelTurn(env agentio.Envelope, turns, pages int) {
	var p codexTurnStartParams
	if json.Unmarshal(env.Params, &p) != nil || (p.ThreadID != "thr-100" && p.ThreadID != "thr-fork") || len(p.Input) == 0 {
		os.Exit(23)
	}
	p.Input[0].Text = fmt.Sprintf("quick:%d/%d/%s/%s", turns, pages, p.Model, p.Effort)
	if p.CollaborationMode != nil {
		var request struct {
			Plan struct {
				Mode     string `json:"mode"`
				Settings struct {
					Model  string `json:"model"`
					Effort string `json:"reasoning_effort"`
				} `json:"settings"`
			} `json:"collaborationMode"`
		}
		if json.Unmarshal(env.Params, &request) != nil || !slices.Contains([]string{"plan", "default"}, request.Plan.Mode) || request.Plan.Settings.Model == "" || request.Plan.Settings.Model != p.Model || request.Plan.Settings.Effort != p.Effort {
			os.Exit(26)
		}
		p.Input[0].Text += "/" + request.Plan.Mode
	}
	encoded, err := json.Marshal(p)
	if err != nil {
		os.Exit(24)
	}
	env.Params = encoded
	handleMockCodexTurnStart(env)
}

func modelTestRouter(t *testing.T) (*Router, *fakeSandboxDriver, TurnRequest) {
	t.Helper()
	driver := newFakeDriver("codex_models")
	r := NewRouter(driver)
	t.Cleanup(func() {
		if err := r.Close(); err != nil {
			t.Error(err)
		}
	})
	return r, driver, TurnRequest{
		SessionID: "project", RunID: "one", ToolID: "codex", BinaryPath: "/bin/codex", WorkDir: t.TempDir(),
		Prompt: "test", Model: "alpha", Effort: "low", Thread: &ThreadReference{},
	}
}

func TestCodexModelInitialRefresh(t *testing.T) {
	for _, mode := range []string{"startup", "startup-switch", "startup-models", "startup-resume"} {
		t.Run(mode, func(t *testing.T) {
			r, driver, req := modelTestRouter(t)
			req.Env = map[string]string{"SOLIR_MOCK_CATALOG": mode}
			if mode == "startup-resume" {
				req.Env["SOLIR_MOCK_CATALOG"] = "startup"
				req.Thread.ThreadID = "thr-100"
			}
			got, err := r.RunTurn(t.Context(), req, nil)
			if mode != "startup" {
				if !errors.Is(err, ErrSessionConfiguration) {
					t.Fatalf("unsafe refresh: %v", err)
				}
				return
			}
			if err != nil || got.Text != "1/4/alpha/low" || driver.prepareCount() != 1 {
				t.Fatalf("expected one turn with a fresh two-page catalog, got %q: %v", got.Text, err)
			}
		})
	}
}

func TestCodexModelDiscoveryAndSwitch(t *testing.T) {
	r, driver, req := modelTestRouter(t)
	var during *SessionOptions
	first, err := r.RunTurn(t.Context(), req, func(e CanonicalEvent) {
		if e.Kind == EventCapabilitiesChanged {
			caps, _ := r.SessionCapabilities(e.ToolID, e.SessionID)
			during = caps.Options
		}
	})
	if err != nil || first.Text != "1/2/alpha/low" || first.Thread == nil || during == nil {
		t.Fatalf("first turn %v, options %+v, error %v", first, during, err)
	}
	if !slices.Equal(during.Models, []string{"alpha", "beta"}) || len(during.ModelOptions) != 2 || during.CurrentModel != "alpha" || during.CurrentEffort != "low" {
		t.Fatalf("unexpected options %+v", during)
	}
	alpha, beta := during.ModelOptions[0], during.ModelOptions[1]
	if alpha.DisplayName != "Alpha Pro" || alpha.DefaultEffort != "low" || !slices.Equal(alpha.EffortLevels, []string{"low"}) || beta.DefaultEffort != "" || !slices.Equal(beta.EffortLevels, []string{"high", "xhigh"}) {
		t.Fatalf("wrong per-model levels %+v", during)
	}
	beta.EffortLevels[0] = "other"
	after, ok := r.SessionCapabilities("codex", req.SessionID)
	if !ok || after.Options.ModelOptions[1].EffortLevels[0] != "high" || r.Capabilities("codex").Options != nil {
		t.Fatal("mutated or leaked session model catalog")
	}
	if _, ok := r.SessionCapabilities("codex", "another"); ok {
		t.Fatal("shared models with an unbound session")
	}
	req.Thread, req.RunID = first.Thread, "two"
	for _, invalid := range []string{"hidden", "stale", "beta"} {
		req.Model = invalid
		if _, err = r.RunTurn(t.Context(), req, nil); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("accepted invalid model/effort %s/low: %v", invalid, err)
		}
	}
	unchanged, ok := r.SessionCapabilities("codex", req.SessionID)
	if !ok || unchanged.Options.CurrentModel != "alpha" || unchanged.Options.CurrentEffort != "low" {
		t.Fatal("rejected model changed the accepted selection")
	}
	req.Model, req.Effort = "beta", "xhigh"
	second, err := r.RunTurn(t.Context(), req, nil)
	if err != nil || second.Text != "2/10/beta/xhigh" || second.Thread == nil || second.Thread.ThreadID != first.Thread.ThreadID || driver.prepareCount() != 1 {
		t.Fatalf("model switch: %+v %v", second, err)
	}
	after, ok = r.SessionCapabilities("codex", req.SessionID)
	if !ok || after.Options.CurrentModel != "beta" || after.Options.CurrentEffort != "xhigh" || !slices.Equal(after.Options.EffortLevels, []string{"high", "xhigh"}) {
		t.Fatalf("stale selection %+v", after)
	}
	r.DropSession(req.SessionID)
	if _, ok = r.SessionCapabilities("codex", req.SessionID); ok {
		t.Fatal("dropped session retained options")
	}
}

func TestCodexModelColdRejectionKeepsChoices(t *testing.T) {
	r, _, req := modelTestRouter(t)
	req.Model = "bundled-only"
	_, err := r.RunTurn(t.Context(), req, nil)
	if !errors.Is(err, ErrSessionConfiguration) || !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("missing recoverable configuration failure: %v", err)
	}
	c, ok := r.SessionCapabilities("codex", req.SessionID)
	if !ok || !slices.Equal(c.Options.Models, []string{"alpha", "beta"}) || c.Options.CurrentModel != "" {
		t.Fatal("missing account catalog after a rejected first choice")
	}
	req.Model, req.Effort, req.RunID = "beta", "high", "manual-retry"
	retry, err := r.RunTurn(t.Context(), req, nil)
	if err != nil || retry.Text != "1/4/beta/high" {
		t.Fatalf("stale choice consumed a turn or blocked recovery: %v %v", retry, err)
	}
}

func TestCodexModelFallbackAndIsolation(t *testing.T) {
	for _, tc := range []struct {
		mode, want string
	}{
		{"missing", "1/0/alpha/low"}, {"cycle", "1/2/alpha/low"}, {"invalid", "1/1/alpha/low"},
		{"unavailable", "1/1/alpha/low"}, {"routed", "1/0/provider-model/low"}, {"switch", ""},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			r, _, req := modelTestRouter(t)
			req.Env = map[string]string{"SOLIR_MOCK_CATALOG": tc.mode}
			if tc.mode == "routed" {
				req.Env["SOLIR_MAAS_API_KEY"] = "fixture"
				req.Model = "provider-model"
			}
			result, err := r.RunTurn(t.Context(), req, nil)
			if result.Text != tc.want || (err != nil) != (tc.mode == "switch") {
				t.Fatalf("unexpected fallback %+v %v", result, err)
			}
			if _, ok := r.SessionCapabilities("codex", req.SessionID); ok {
				t.Fatal("unverified or partial list surfaced")
			}
		})
	}
}

func TestCodexModelWorkerChange(t *testing.T) {
	r, driver, req := modelTestRouter(t)
	req.Thread = nil
	req.Model, req.Effort = "auto", ""
	if first, err := r.RunTurn(t.Context(), req, nil); err != nil || first.Text != "1/2//" {
		t.Fatalf("automatic selection %+v %v", first, err)
	}
	if c, ok := r.SessionCapabilities(req.ToolID, req.SessionID); !ok || c.Options.CurrentModel != "" || len(c.Options.EffortLevels) != 0 {
		t.Fatal("automatic selection inferred a model from the provider recommendation")
	}
	req.WorkerIsolationKey = "other-profile"
	req.Env = map[string]string{"SOLIR_MOCK_CATALOG": "unavailable"}
	if _, err := r.RunTurn(t.Context(), req, nil); err != nil || driver.prepareCount() != 2 {
		t.Fatalf("worker switch: %v", err)
	}
	if _, ok := r.SessionCapabilities(req.ToolID, req.SessionID); ok {
		t.Fatal("previous worker model options leaked")
	}
}

func TestCodexModelAccountUpdateAndDisposal(t *testing.T) {
	r, driver, req := modelTestRouter(t)
	first, err := r.RunTurn(t.Context(), req, nil)
	if err != nil || first.Thread == nil {
		t.Fatalf("first turn %v %v", first, err)
	}
	runtime, _ := r.adapterForTool(req.ToolID)
	adapter, ok := runtime.(*CodexAppServerAdapter)
	if !ok || adapter == nil {
		t.Fatalf("unexpected Codex adapter %T", runtime)
	}
	worker, threadID := adapter.lookupThreadWorker(req.SessionID)
	if worker == nil || threadID != first.Thread.ThreadID {
		t.Fatalf("missing worker for the active thread %q", first.Thread.ThreadID)
	}
	worker.dispatchLine([]byte(`{"method":"account/updated","params":{"reason":"workspaceRoutingReady"}}`))
	if _, ok := r.SessionCapabilities(req.ToolID, req.SessionID); !ok {
		t.Fatal("workspaceRoutingReady notification invalidated the loaded model catalog")
	}
	worker.dispatchLine([]byte(`{"method":"account/updated","params":{}}`))
	if _, ok := r.SessionCapabilities(req.ToolID, req.SessionID); ok {
		t.Fatal("account change retained the previous model catalog")
	}
	req.Thread, req.RunID = first.Thread, "next"
	second, err := r.RunTurn(t.Context(), req, nil)
	if err != nil || second.Text != "2/4/alpha/low" || driver.prepareCount() != 1 {
		t.Fatalf("account refresh %+v %v", second, err)
	}
	worker.shutdown(ErrAdapterClosed)
	if _, ok := r.SessionCapabilities(req.ToolID, req.SessionID); ok || worker.models.Load() != nil {
		t.Fatal("disposed worker retained model options")
	}
}

func TestCodexModelLateReply(t *testing.T) {
	for _, invalidate := range []string{"account", "session"} {
		t.Run(invalidate, func(t *testing.T) {
			reader, stdin := io.Pipe()
			t.Cleanup(func() { agentio.Close(reader, "reader"); agentio.Close(stdin, "writer") })
			worker := &codexWorker{Client: agentio.NewClient("codex", stdin)}
			adapter := NewCodexAppServerAdapter(nil)
			adapter.workers[worker.key] = worker
			request := &parsedTurnRequest{sessionID: "active", sink: noopSink}
			result := make(chan error, 1)
			go func() { result <- adapter.prepareCodexSession(t.Context(), worker, request, true) }()
			decoder := json.NewDecoder(reader)
			reply := func(method, body string) {
				t.Helper()
				var env agentio.Envelope
				if err := decoder.Decode(&env); err != nil || env.Method != method {
					t.Fatalf("expected %s, got %s: %v", method, env.Method, err)
				}
				worker.dispatchLine(fmt.Appendf(nil, `{"id":%s,"result":%s}`, env.ID, body))
			}
			const identity = `{"activeSessionId":"abc","sessions":[{"sessionId":"abc","isActive":true,"userId":"actor","selectedWorkspaceAccountId":"team"}]}`
			reply("accountSession/list", identity)
			reply("model/list", `{"data":[{"model":"alpha"}]}`)
			if invalidate == "session" {
				adapter.DropSession(request.sessionID)
			}
			if invalidate == "account" {
				worker.dispatchLine([]byte(`{"method":"account/updated","params":{}}`))
			}
			reply("accountSession/list", identity)
			if err := <-result; err == nil {
				t.Fatal("late reply was accepted")
			}
			request.sink = func(CanonicalEvent) { t.Fatal("late selection published capabilities") }
			adapter.confirmCodexSelection(&codexActiveTurn{sessionID: request.sessionID, worker: worker}, request)
			if _, ok := adapter.SessionCapabilities("codex", request.sessionID); ok {
				t.Fatal("late reply repopulated expired session")
			}
		})
	}
}
