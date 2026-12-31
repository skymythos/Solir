package adapters

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

type providerFixture struct {
	tool, model, effort string
	calls               []string
}

func (f *providerFixture) models() (string, []acpConfigOptionValue) {
	if f.tool != "dsh" {
		return f.model, []acpConfigOptionValue{{Value: "fast"}, {Value: "pro"}}
	}
	return `["deepseek-official","` + f.model + `"]`, []acpConfigOptionValue{
		{Options: []acpConfigOptionValue{{Value: `["deepseek-official","fast"]`}, {Value: `["deepseek-official","pro"]`}}},
		{Options: []acpConfigOptionValue{{Value: `["unrelated","third"]`}}},
	}
}

func (f *providerFixture) options() []acpConfigOption {
	current, models := f.models()
	options := []acpConfigOption{
		{ID: "model", Category: "model", CurrentValue: current, Options: models},
		{ID: "reasoning_effort", Category: "thought_level", CurrentValue: f.effort, Options: []acpConfigOptionValue{{Value: "low"}, {Value: "high"}}},
	}
	if f.tool == "qwen" {
		options = append(options, acpConfigOption{ID: "mode", Category: "mode", CurrentValue: "default", Options: []acpConfigOptionValue{{Value: "default"}, {Value: "plan"}}})
	}
	return options
}

func (f *providerFixture) configure(params json.RawMessage) bool {
	var cfg struct{ ConfigID, Value string }
	if json.Unmarshal(params, &cfg) != nil {
		return false
	}
	switch cfg.ConfigID {
	case "model":
		want := "pro"
		if f.tool == "dsh" {
			want = `["deepseek-official","pro"]`
		}
		if cfg.Value != want {
			return false
		}
		f.model = "pro"
	case "reasoning_effort":
		if cfg.Value != "high" && cfg.Value != "low" {
			return false
		}
		f.effort = cfg.Value
		if os.Getenv("SOLIR_MOCK_SELECTION") == "drift" {
			f.model = "fast"
		}
	default:
		return false
	}
	providerUpdate(map[string]any{"sessionUpdate": "config_option_update", "configOptions": f.options()})
	return true
}

func providerUpdate(update map[string]any) {
	writeMockLine(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{"sessionId": "bound", "update": update}})
}

func (f *providerFixture) prompt(in *bufio.Scanner, params json.RawMessage) bool {
	var prompt acpSessionPromptParams
	if json.Unmarshal(params, &prompt) != nil || prompt.SessionID != "bound" || len(prompt.Prompt) == 0 {
		return false
	}
	if f.model != "pro" || f.effort != "high" || (len(prompt.Prompt) == 2) != (f.tool != "grok") {
		return false
	}
	providerUpdate(map[string]any{"sessionUpdate": "agent_thought_chunk", "content": map[string]string{"type": "text", "text": "checking"}})
	providerUpdate(map[string]any{"sessionUpdate": "tool_call", "toolCallId": "call", "title": "shell", "kind": "other", "status": "in_progress", "rawInput": map[string]string{"command": "echo sk-secret-1234"}})
	writeMockLine(json.RawMessage(`{"jsonrpc":"2.0","id":41,"method":"session/request_permission","params":{"sessionId":"bound","toolCall":{"toolCallId":"call"},"options":[{"optionId":"persist","kind":"allow_always"},{"optionId":"allow-once","kind":"allow_once"},{"optionId":"reject-once","kind":"reject_once"}]}}`))
	if !in.Scan() {
		return false
	}
	if strings.Contains(in.Text(), "session/cancel") {
		return true
	}
	if !strings.Contains(in.Text(), `"optionId":"allow-once"`) || !strings.Contains(in.Text(), `"id":41`) {
		return false
	}
	providerUpdate(map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": "call", "status": "completed", "content": []any{map[string]any{"type": "content", "content": map[string]string{"type": "text", "text": "ok"}}}})
	providerUpdate(map[string]any{"sessionUpdate": "usage_update", "used": 4321, "size": 65536})
	for _, piece := range []string{strings.Join(f.calls, ","), " " + prompt.Prompt[0].Text + " sk-secret-1234"} {
		providerUpdate(map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]string{"type": "text", "text": piece}})
	}
	return true
}

func mockACPProvider() {
	f := providerFixture{tool: filepath.Base(os.Getenv("SOLIR_MOCK_BINARY")), model: "fast", effort: "low"}
	selection := os.Getenv("SOLIR_MOCK_SELECTION")
	if selection == "unknown" {
		f.effort = ""
	}
	in := bufio.NewScanner(os.Stdin)
	for in.Scan() {
		var env agentio.Envelope
		if json.Unmarshal(in.Bytes(), &env) != nil {
			return
		}
		f.calls = append(f.calls, env.Method)
		result := map[string]any{}
		switch env.Method {
		case "initialize":
			sessionCaps := map[string]any{"close": map[string]any{}}
			if f.tool != "grok" {
				sessionCaps["resume"] = map[string]any{}
			}
			result["protocolVersion"] = 1
			result["agentCapabilities"] = map[string]any{"sessionCapabilities": sessionCaps, "loadSession": true, "promptCapabilities": map[string]bool{"image": f.tool != "grok"}}
		case "session/new":
			result["sessionId"] = "bound"
			result["configOptions"] = f.options()
			if selection == "direct" {
				var params acpSessionNewParams
				if json.Unmarshal(env.Params, &params) != nil || params.Model == "" {
					return
				}
				f.model, f.effort = params.Model, ""
				delete(result, "configOptions")
			}
		case "session/resume", "session/load":
			if !strings.Contains(string(env.Params), `"sessionId":"bound"`) {
				return
			}
			providerUpdate(map[string]any{"sessionUpdate": "agent_message_chunk", "text": "old"})
			result["configOptions"] = f.options()
		case "session/set_config_option":
			if !f.configure(env.Params) {
				return
			}
			result["configOptions"] = f.options()
		case "session/prompt":
			if selection != "" {
				bumpCounterFile(os.Getenv("SOLIR_MOCK_COUNTER_FILE"))
				result["model"], result["text"] = f.model, f.model+"/"+f.effort
				if selection == "misreport" {
					result["model"] = "other"
				}
			} else if !f.prompt(in, env.Params) {
				return
			}
			result["stopReason"] = "end_turn"
		case "session/close":
			if path := os.Getenv("SOLIR_MOCK_CLOSE"); path != "" && len(env.ID) > 0 {
				if err := os.WriteFile(path, env.Params, 0o600); err != nil {
					return
				}
			}
		default:
			return
		}
		writeMockLine(agentio.Response{JSONRPC: "2.0", ID: env.ID, Result: result})
	}
}

func providerRequest(t *testing.T, tool string) TurnRequest {
	t.Helper()
	req := TurnRequest{SessionID: "turns", RunID: "first", ToolID: tool, BinaryPath: "/bin/" + tool, WorkDir: t.TempDir(), Prompt: "history-and-prompt", ResumePrompt: "new-message", Model: "pro", Effort: "high", Thread: &ThreadReference{Account: "owner"}, ScrubFunc: testSecretScrubber, Images: []PromptImage{{MIME: "image/jpeg", Data: "/9j/2Q=="}}}
	if tool == "dsh" {
		dir := t.TempDir()
		req.Env = map[string]string{"SOLIR_MAAS_API_KEY": "sk-secret-1234", "DSH_HOME": t.TempDir(), "SOLIR_EPHEMERAL_RUN_DIR": dir}
		req.ExtraArgs = []string{"--patch", filepath.Join(dir, "maas-patch.yml")}
	}
	return req
}

func TestACPProviderTurns(t *testing.T) {
	for _, test := range []struct {
		tool, restore string
		args          []string
	}{
		{"qwen", "session/resume", []string{"--acp"}},
		{"grok", "session/load", []string{"agent", "stdio"}},
		{"dsh", "session/resume", []string{"--profile", "acp"}},
	} {
		t.Run(test.tool, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			d := newFakeDriver("acp_provider")
			path := filepath.Join(t.TempDir(), "closed")
			d.extraEnv = map[string]string{"SOLIR_MOCK_CLOSE": path}
			r := NewRouter(d)
			t.Cleanup(func() {
				if err := r.Close(); err != nil {
					t.Error(err)
				}
			})
			req := providerRequest(t, test.tool)
			first := runProviderTurn(ctx, t, r, req)
			if !slices.Equal(d.lastSpec().Args, append(test.args, req.ExtraArgs...)) || !strings.Contains(first.Text, "session/new") || !strings.Contains(first.Text, req.Prompt) {
				t.Fatalf("wrong launch: %v %q", d.lastSpec().Args, first.Text)
			}
			caps, ok := r.SessionCapabilities(test.tool, req.SessionID)
			if !ok || caps.PersistentThreads != Native || caps.Options == nil || caps.Options.CurrentModel != "pro" || caps.Options.CurrentEffort != "high" || !slices.Equal(caps.Options.Models, []string{"fast", "pro"}) {
				t.Fatalf("missing choices: %+v %+v", caps, caps.Options)
			}
			if (caps.Plan == Native) != (test.tool == "qwen") || (caps.ImageInput == Native) != (test.tool != "grok") {
				t.Fatalf("wrong negotiated features: %+v", caps)
			}
			req.Thread = first.Thread
			req.RunID, req.WorkerIsolationKey = "next", "renewed"
			second := runProviderTurn(ctx, t, r, req)
			if !strings.Contains(second.Text, test.restore) || strings.Contains(second.Text, req.Prompt) || !strings.Contains(second.Text, req.ResumePrompt) || strings.Contains(second.Text, "old") {
				t.Fatalf("unsafe restore: %q", second.Text)
			}
			if d.prepareCount() != 2 {
				t.Fatalf("launch count: %d", d.prepareCount())
			}
			r.DropSession(req.SessionID)
			if _, ok := r.SessionCapabilities(test.tool, req.SessionID); ok {
				t.Fatal("stale capabilities after drop")
			}
			if b, err := os.ReadFile(path); err != nil || !strings.Contains(string(b), "bound") {
				t.Fatalf("session was not closed: %v", err)
			}
		})
	}
}

func runProviderTurn(ctx context.Context, t *testing.T, r *Router, req TurnRequest) TurnResult {
	t.Helper()
	counts := map[EventKind]int{}
	res, err := r.RunTurn(ctx, req, func(ev CanonicalEvent) {
		counts[ev.Kind]++
		switch ev.Kind {
		case EventApprovalNeeded:
			if ev.Approval.Target != "echo [REDACTED]" {
				t.Errorf("approval target %q", ev.Approval.Target)
			}
			if e := r.RespondApproval(req.SessionID, ev.Approval.RequestID, "accept"); e != nil {
				t.Error(e)
			}
			if e := r.RespondApproval(req.SessionID, ev.Approval.RequestID, "accept"); !errors.Is(e, ErrInvalidRequest) {
				t.Errorf("duplicate permission accepted: %v", e)
			}
		case EventToolCompleted:
			if ev.Title != "shell" || ev.Command != "echo [REDACTED]" || ev.Text != "ok" {
				t.Errorf("incomplete tool payload %+v", ev)
			}
		case EventUsageUpdated:
			if ev.InputTokens != 4321 || ev.ContextWindow != 65536 {
				t.Errorf("missing usage: %+v", ev)
			}
		}
	})
	if err != nil || res.Thread == nil || res.Thread.TurnID != req.RunID || strings.Count(res.Text, "session/prompt") != 1 || !strings.HasSuffix(res.Text, "[REDACTED]") {
		t.Fatalf("turn failed %v %+v", err, res)
	}
	if counts[EventThinkingDelta] != 1 || counts[EventToolCall] != 1 || counts[EventToolCompleted] != 1 || counts[EventApprovalNeeded] != 1 || counts[EventTextDelta] != 2 || counts[EventTurnCompleted] != 1 || counts[EventUsageUpdated] != 1 || (counts[EventImageFallback] == 1) != (req.ToolID == "grok") {
		t.Fatalf("unexpected transcript %v", counts)
	}
	return res
}

func TestACPProviderInterruptionInvalidatesPendingApproval(t *testing.T) {
	for _, tool := range []string{"qwen", "grok", "dsh"} {
		t.Run(tool, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			d := newFakeDriver("acp_provider")
			p := NewACPPool(d)
			t.Cleanup(func() {
				if err := p.Close(); err != nil {
					t.Error(err)
				}
			})
			req := providerRequest(t, tool)
			cancelled := false
			res, err := p.RunTurn(ctx, req, func(ev CanonicalEvent) {
				if ev.Kind == EventTurnCompleted {
					t.Error("interrupted prompt committed a response")
				}
				if ev.Kind != EventApprovalNeeded {
					return
				}
				cancelled = true
				if err := p.Interrupt(req.SessionID); err != nil {
					t.Error(err)
				}
				if err := p.RespondApproval(req.SessionID, ev.Approval.RequestID, "accept"); err == nil {
					t.Error("stale approval was sent")
				}
			})
			if !cancelled || !errors.Is(err, context.Canceled) || res.Thread != nil || p.HasThread(req.SessionID) {
				t.Fatalf("interruption did not detach the session: %v", err)
			}
			p.mu.Lock()
			defer p.mu.Unlock()
			if len(p.workers)+len(p.active)+len(p.starting) != 0 || d.prepareCount() != 1 {
				t.Fatal("interrupted worker retained or retried")
			}
		})
	}
}

func TestACPPermissionScope(t *testing.T) {
	options := []acpPermOption{
		{OptionID: "proceed_always_and_save", Kind: "allow_always"},
		{OptionID: "proceed_always", Kind: "allow_always"},
		{OptionID: "once", Kind: "allow_once"},
		{OptionID: "reject", Kind: "reject_once"},
	}
	for _, test := range []struct {
		tool, decision string
		n              int
		want           string
	}{
		{"qwen", "acceptForSession", 4, "proceed_always"},
		{"qwen", "acceptForSession", 1, ""},
		{"qwen", "accept", 2, ""},
		{"qwen", "accept", 4, "once"},
		{"grok", "acceptForSession", 4, "once"},
		{"dsh", "decline", 4, "reject"},
		{"grok", "decline", 3, ""},
		{"dsh", "accept", 0, ""},
	} {
		got := acpPermissionOutcome(test.tool, test.decision, options[:test.n])
		if got["optionId"] != test.want || (got["outcome"] == "selected") != (test.want != "") {
			t.Fatalf("invalid permission scope: %+v -> %v", test, got)
		}
	}
}

func TestACPProviderRejectsInvalidSettingsBeforePrompt(t *testing.T) {
	d := newFakeDriver("acp_provider")
	p := NewACPPool(d)
	t.Cleanup(func() {
		if err := p.Close(); err != nil {
			t.Error(err)
		}
	})
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	run := func(req TurnRequest) {
		t.Helper()
		res, err := p.RunTurn(ctx, req, func(ev CanonicalEvent) {
			if ev.Kind == EventTurnStarted || ev.Kind == EventTurnCompleted {
				t.Errorf("prompt submitted with invalid %s settings", req.ToolID)
			}
		})
		if err == nil || res.Thread != nil || p.HasThread(req.SessionID) {
			t.Errorf("provider retained an invalid configuration: %s %v", req.ToolID, err)
		}
	}
	req := providerRequest(t, "dsh")
	req.CollaborationMode = "plan"
	run(req)
	req.CollaborationMode = ""
	req.ExtraArgs[1] = filepath.Join(t.TempDir(), "maas-patch.yml")
	run(req)
	if d.prepareCount() != 0 {
		t.Fatal("invalid launch started a process")
	}
	for _, tool := range []string{"qwen", "grok", "dsh"} {
		req = providerRequest(t, tool)
		req.Model = "not-offered"
		run(req)
		req.Model, req.Effort = "pro", "not-offered"
		run(req)
	}
}

func checkLocalACPSettings(t *testing.T, meta *acpSessionMeta, req *parsedTurnRequest) error {
	t.Helper()
	fixture := newACPInteraction(meta.toolID)
	ctx, cancel := acpConfigBudget.bind(t.Context())
	defer cancel()
	err := meta.configure(ctx, fixture.worker, req)
	if fixture.wire.Len() != 0 {
		t.Fatalf("%s changed provider settings during local validation", meta.toolID)
	}
	return err
}

func TestACPProviderResumeCannotRaisePermissions(t *testing.T) {
	for _, tc := range []struct {
		current, requested string
		allowed            bool
	}{
		{"yolo", "standard", false},
		{"bypassPermissions", "auto", false},
		{"acceptEdits", "strict", false},
		{"auto", "standard", false},
		{"auto", "auto", true},
		{"default", "standard", true},
		{"dontAsk", "strict", true},
		{"", "standard", true},
	} {
		meta := acpSessionMeta{toolID: "qwen", currentMode: tc.current}
		req := parsedTurnRequest{toolID: "qwen", permissionMode: tc.requested}
		err := checkLocalACPSettings(t, &meta, &req)
		if (err == nil) != tc.allowed {
			t.Errorf("resumed %q with %q, got %v", tc.current, tc.requested, err)
		}
	}
}

func TestACPDshRequiresProviderAndModelPair(t *testing.T) {
	m := acpSessionMeta{toolID: "dsh", dshProvider: "deepseek-official", legacyModel: "pro"}
	req := parsedTurnRequest{toolID: "dsh", model: "pro"}
	m.replaceOptions(nil)
	if err := checkLocalACPSettings(t, &m, &req); err == nil {
		t.Fatal("unscoped model string confirmed a managed provider")
	}
	for _, value := range []string{`["other","pro"]`, `["deepseek-official",""]`, `["deepseek-official","pro"]`} {
		m.replaceOptions([]acpConfigOption{{ID: "model", CurrentValue: value}})
		if err := checkLocalACPSettings(t, &m, &req); (err == nil) != (value == `["deepseek-official","pro"]`) {
			t.Errorf("provider confirmation for %s: %v", value, err)
		}
	}
}
