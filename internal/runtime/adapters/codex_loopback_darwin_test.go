package adapters

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const firstProbe = "fixture-probe"
const nextProbe = "second-probe"

type loopbackRequests struct {
	mu       sync.Mutex
	purposes []string
	pairs    []string
}

func loopbackPurpose(input []json.RawMessage) string {
	var msg struct {
		Role    string
		Content []struct{ Text string }
	}
	if len(input) == 0 || json.Unmarshal(input[len(input)-1], &msg) != nil || msg.Role != "user" || len(msg.Content) == 0 {
		return ""
	}
	text := msg.Content[0].Text
	switch text {
	case firstProbe, nextProbe:
		return text
	}
	lower := strings.ToLower(text)
	if strings.Contains(lower, "checkpoint compaction") && !strings.Contains(lower, nextProbe) {
		return "compaction"
	}
	return ""
}

func (l *loopbackRequests) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || r.URL.Path != "/v1/responses" {
		http.NotFound(w, r)
		return
	}
	var data struct {
		Input     []json.RawMessage `json:"input"`
		Model     string            `json:"model"`
		Reasoning struct {
			Effort string `json:"effort"`
		} `json:"reasoning"`
	}
	if err := json.NewDecoder(r.Body).Decode(&data); err != nil {
		http.Error(w, "invalid fixture request", http.StatusBadRequest)
		return
	}
	l.mu.Lock()
	l.purposes = append(l.purposes, loopbackPurpose(data.Input))
	l.pairs = append(l.pairs, data.Model+"/"+data.Reasoning.Effort)
	id := len(l.pairs)
	l.mu.Unlock()
	w.Header().Set("Content-Type", "text/event-stream")
	if _, err := fmt.Fprintf(w, `event: response.created
data: {"type":"response.created","response":{"id":"resp_%[1]d","status":"in_progress","output":[]}}

event: response.output_item.done
data: {"type":"response.output_item.done","output_index":0,"item":{"id":"msg_%[1]d","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"fixture_ok","annotations":[]}]}}

event: response.completed
data: {"type":"response.completed","response":{"id":"resp_%[1]d","status":"completed","usage":{"input_tokens":1,"output_tokens":1,"total_tokens":2}}}

`, id); err != nil {
		return
	}
}

func (l *loopbackRequests) expect(t *testing.T, want ...string) {
	t.Helper()
	l.mu.Lock()
	defer l.mu.Unlock()
	if !slices.Equal(l.pairs, want) {
		t.Fatalf("local requests %q, want %q", l.pairs, want)
	}
	t.Logf("local requests %q", l.pairs)
}

func localCodex(t *testing.T) (*CodexAppServerAdapter, TurnRequest, *loopbackRequests) {
	t.Helper()
	if os.Getenv("SOLIR_CODEX_LOOPBACK_E2E") != "1" {
		t.Skip("set SOLIR_CODEX_LOOPBACK_E2E=1 and SOLIR_CODEX_BIN to exercise the installed CLI against the loopback fixture")
	}
	bin := os.Getenv("SOLIR_CODEX_BIN")
	if !filepath.IsAbs(bin) {
		t.Fatal("SOLIR_CODEX_BIN must be an absolute path")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	_, layout := temporaryAgentProfile(t)
	captures := new(loopbackRequests)
	server := httptest.NewServer(captures)
	t.Cleanup(server.Close)
	profile := localCodexProfile(t, layout, server.URL, "approval_policy=\"never\"\nsandbox_mode=\"read-only\"\n")
	return newLoopbackAdapter(t), TurnRequest{SessionID: "local", RunID: "first", ToolID: "codex", BinaryPath: bin, WorkDir: t.TempDir(), Model: "gpt-5.3-codex", Effort: "high", Prompt: firstProbe, ApprovalPolicy: "never", ReadOnly: true, Env: map[string]string{"CODEX_HOME": profile}, ExecSpecBase: sandbox.ExecSpec{ProfileID: "default", Layout: layout, UserHome: home, ReadOnlyWorkDir: true}}, captures
}

func localCodexProfile(t *testing.T, layout *sandbox.SandboxLayout, url, defaults string) string {
	t.Helper()
	profile := filepath.Join(layout.ProfileHome("default"), ".codex")
	if err := os.MkdirAll(profile, 0700); err != nil {
		t.Fatal(err)
	}
	config := fmt.Sprintf(`model_provider="fixture"
model="gpt-5.5"
model_reasoning_effort="medium"
%scheck_for_update_on_startup=false
cli_auth_credentials_store="file"
[analytics]
enabled=false
[feedback]
enabled=false
[model_providers.fixture]
name="Local fixture"
base_url="%s/v1"
wire_api="responses"
request_max_retries=0
stream_max_retries=0
`, defaults, url)
	if err := os.WriteFile(filepath.Join(profile, "config.toml"), []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	return profile
}

func newLoopbackAdapter(t *testing.T) *CodexAppServerAdapter {
	t.Helper()
	adapter := NewCodexAppServerAdapter(sandbox.NewDefaultDriver())
	t.Cleanup(func() {
		if err := adapter.Close(); err != nil {
			t.Error(err)
		}
	})
	return adapter
}

func TestCodexLoopbackReset(t *testing.T) {
	adapter, req, httpCalls := localCodex(t)
	for _, tc := range []struct{ id, model, effort, plan string }{
		{"explicit", "gpt-5.3-codex", "high", ""},
		{"auto", "auto", "", ""},
		{"plan", "gpt-5.5", "high", "plan"},
		{"clear-effort", "gpt-5.5", "", ""},
	} {
		req.RunID, req.Model, req.Effort, req.CollaborationMode = tc.id, tc.model, tc.effort, tc.plan
		res, err := adapter.RunTurn(t.Context(), req, nil)
		if err != nil || res.Text != "fixture_ok" {
			t.Fatalf("%s: %v %q", tc.id, err, res.Text)
		}
	}
	httpCalls.expect(t, "gpt-5.3-codex/high", "gpt-5.5/medium", "gpt-5.5/high", "gpt-5.5/medium")
}

type fixtureAccount struct {
	io.WriteCloser
	worker          *codexWorker
	invalidateAt    string
	rejectModelList bool
	pages, turns    int
}

func (f *fixtureAccount) Write(line []byte) (int, error) {
	var req agentio.Envelope
	if err := json.Unmarshal(line, &req); err != nil {
		return 0, err
	}
	switch req.Method {
	case codexAccountSessionList:
		f.worker.dispatchLine(fmt.Appendf(nil, `{"id":%s,"result":{"activeSessionId":"test","sessions":[{"sessionId":"test","userId":"actor","selectedWorkspaceAccountId":"fixture","isActive":true}]}}`, req.ID))
		return len(line), nil
	case codexModelList:
		f.pages++
		if f.rejectModelList {
			f.worker.dispatchLine(fmt.Appendf(nil, `{"id":%s,"error":{"code":-32000,"message":"catalog timeout"}}`, req.ID))
			return len(line), nil
		}
	case codexTurnStart:
		f.turns++
	}
	if req.Method == f.invalidateAt {
		f.worker.dispatchLine([]byte(`{"method":"account/updated","params":{}}`))
	}
	return f.WriteCloser.Write(line)
}

func bindFixtureAccount(t *testing.T, a *CodexAppServerAdapter, req TurnRequest) *fixtureAccount {
	t.Helper()
	p, err := parseTurnRequest(req, nil)
	if err != nil {
		t.Fatal(err)
	}
	w, err := a.acquireWorkerLeased(t.Context(), &p, false)
	if err != nil {
		t.Fatal(err)
	}
	f := &fixtureAccount{worker: w, WriteCloser: w.Input}
	w.Input = f
	return f
}

func TestCodexLoopbackCatalogAndAccount(t *testing.T) {
	a, req, capture := localCodex(t)
	f := bindFixtureAccount(t, a, req)
	req.Model, req.Effort = "solir-unlisted", ""
	if _, err := a.RunTurn(t.Context(), req, nil); !errors.Is(err, ErrSessionConfiguration) {
		t.Fatalf("unknown selection: %v", err)
	}
	before, ok := a.SessionCapabilities("codex", req.SessionID)
	if !ok || len(before.Options.Models) == 0 {
		t.Fatal("installed CLI did not return a model catalog")
	}
	count := f.pages
	f.worker.dispatchLine([]byte(`{"method":"model/list/changed","params":{}}`))
	if _, ok := a.SessionCapabilities("codex", req.SessionID); ok {
		t.Fatal("stale catalog survived notification")
	}
	req.Model = before.Options.Models[0]
	req.Effort = before.Options.ModelOptions[0].DefaultEffort
	f.invalidateAt = codexThreadStart
	if _, err := a.RunTurn(t.Context(), req, nil); !errors.Is(err, ErrSessionConfiguration) {
		t.Fatalf("invalidated start: %v", err)
	}
	if f.pages <= count || f.turns != 0 || f.worker.models.Load() != nil {
		t.Fatalf("catalog pages %d, turn starts %d, stale catalog %t", f.pages, f.turns, f.worker.models.Load() != nil)
	}
	t.Logf("%d installed choices, %d catalog pages, %d turn starts under injected account invalidation", len(before.Options.Models), f.pages, f.turns)
	capture.expect(t)
}

func (l *loopbackRequests) expectContinuation(t *testing.T, before string) {
	t.Helper()
	l.mu.Lock()
	defer l.mu.Unlock()
	var userPairs []string
	for i, kind := range l.purposes {
		switch kind {
		case "compaction":
			if i == 0 || i == len(l.pairs)-1 {
				t.Fatal("unexpected standalone compaction")
			}
			t.Logf("CLI context compaction via %s", l.pairs[i])
		case firstProbe, nextProbe:
			userPairs = append(userPairs, l.pairs[i]+"/"+kind)
		default:
			t.Fatal("unclassified CLI request")
		}
	}
	if !slices.Equal(userPairs, []string{before + "/" + firstProbe, "gpt-5.5/medium/" + nextProbe}) {
		t.Fatalf("unexpected user requests %q", userPairs)
	}
	t.Logf("user requests %q", userPairs)
}

func continuationModel(t *testing.T, w *codexWorker) string {
	t.Helper()
	catalog := w.listModels(t.Context(), "fixture")
	if catalog == nil || catalog.find("gpt-5.5") == nil {
		t.Fatal("missing loopback profile model")
	}
	for _, option := range catalog.options {
		if option.Model != "gpt-5.5" && slices.Contains(option.EffortLevels, "high") {
			return option.Model
		}
	}
	t.Fatal("need an alternate model with high effort")
	return ""
}

func TestCodexLoopbackCold(t *testing.T) {
	for _, tc := range []struct {
		name         string
		fork         bool
		sameModel    bool
		invalidateAt string
	}{
		{name: "resume"}, {name: "fork", fork: true}, {name: "same", sameModel: true},
		{name: "blocked-resume", invalidateAt: codexThreadResume},
		{name: "blocked-fork", fork: true, invalidateAt: codexThreadFork},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, req, capture := localCodex(t)
			f := bindFixtureAccount(t, a, req)
			req.Thread = &ThreadReference{}
			req.Model, req.Effort, req.CollaborationMode = continuationModel(t, f.worker), "high", "plan"
			if tc.sameModel {
				req.Model = "gpt-5.5"
			}
			first, err := a.RunTurn(t.Context(), req, nil)
			if err != nil || first.Text != "fixture_ok" || first.Thread == nil || first.Thread.Account == "" || f.turns != 1 {
				t.Fatalf("first turn %d: %v", f.turns, err)
			}
			if err := a.Close(); err != nil {
				t.Fatal(err)
			}
			before := req.Model + "/" + req.Effort
			req.RunID, req.Model, req.Effort, req.CollaborationMode, req.Prompt = "second", "auto", "", "", nextProbe
			ref := *first.Thread
			ref.Fork = tc.fork
			req.Thread = &ref
			next := newLoopbackAdapter(t)
			control := bindFixtureAccount(t, next, req)
			control.invalidateAt = tc.invalidateAt
			res, err := next.RunTurn(t.Context(), req, nil)
			if tc.invalidateAt != "" {
				if !errors.Is(err, ErrSessionConfiguration) || control.turns != 0 {
					t.Fatalf("invalidated continuation %d: %v", control.turns, err)
				}
				capture.expect(t, before)
				return
			}
			if err != nil || res.Thread == nil || res.Text != "fixture_ok" || control.turns != 1 {
				t.Fatalf("continued turn %d: %v", control.turns, err)
			}
			if (first.Thread.ThreadID == res.Thread.ThreadID) == tc.fork {
				t.Fatal("unexpected thread identity")
			}
			capture.expectContinuation(t, before)
		})
	}
}

func TestCodexLoopbackUnconfiguredAutoContinuation(t *testing.T) {
	for _, rejectCatalog := range []bool{true, false} {
		t.Run(fmt.Sprintf("rejectCatalog=%t", rejectCatalog), func(t *testing.T) {
			a, req, httpCalls := localCodex(t)
			configPath := filepath.Join(req.Env["CODEX_HOME"], "config.toml")
			rawCfg, err := os.ReadFile(configPath)
			if err != nil {
				t.Fatal(err)
			}
			var stripped []string
			for line := range strings.SplitSeq(string(rawCfg), "\n") {
				if strings.HasPrefix(line, "model=") || strings.HasPrefix(line, "model_reasoning_effort=") {
					continue
				}
				stripped = append(stripped, line)
			}
			if err := os.WriteFile(configPath, []byte(strings.Join(stripped, "\n")), 0600); err != nil {
				t.Fatal(err)
			}
			f := bindFixtureAccount(t, a, req)
			f.rejectModelList = rejectCatalog
			req.Thread = &ThreadReference{}
			req.Model, req.Effort, req.Prompt = "auto", "", firstProbe
			first, err := a.RunTurn(t.Context(), req, nil)
			if err != nil || first.Text != "fixture_ok" || first.Thread == nil || first.Thread.ThreadID == "" {
				t.Fatalf("first auto turn: %+v %v", first, err)
			}
			req.RunID, req.Thread, req.Prompt = "second", first.Thread, nextProbe
			second, err := a.RunTurn(t.Context(), req, nil)
			if err != nil || second.Text != "fixture_ok" || second.Thread == nil || second.Thread.ThreadID != first.Thread.ThreadID {
				t.Fatalf("second auto turn: %+v %v", second, err)
			}
			httpCalls.mu.Lock()
			gotCount := len(httpCalls.pairs)
			httpCalls.mu.Unlock()
			if gotCount != 2 {
				t.Fatalf("expected 2 loopback provider turns, got %d", gotCount)
			}
		})
	}
}
