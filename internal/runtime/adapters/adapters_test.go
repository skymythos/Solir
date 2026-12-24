package adapters

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"

	"go.uber.org/goleak"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func TestMain(m *testing.M) {
	if os.Getenv("SOLIR_ADAPTER_TEST_HELPER") == "1" {
		os.Exit(m.Run())
	}
	goleak.VerifyTestMain(m)
}

type fakeSandboxDriver struct {
	mu       sync.Mutex
	mode     string
	modeByID map[string]string
	extraEnv map[string]string
	specs    []sandbox.ExecSpec
}

func newFakeDriver(mode string) *fakeSandboxDriver {
	return &fakeSandboxDriver{mode: mode}
}

func (d *fakeSandboxDriver) Kind() sandbox.DriverKind {
	return sandbox.DriverOSNative
}

func (d *fakeSandboxDriver) Prepare(ctx context.Context, spec sandbox.ExecSpec) (*sandbox.PreparedCmd, error) {
	d.mu.Lock()
	d.specs = append(d.specs, spec)
	mode := d.mode
	if m, ok := d.modeByID[spec.Binary]; ok {
		mode = m
	}
	extra := cloneEnvMap(d.extraEnv)
	d.mu.Unlock()

	argsJSON, err := json.Marshal(spec.Args)
	if err != nil {
		return nil, err
	}
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestHelperMockAdapterProcess$")
	env := append([]string(nil), os.Environ()...)
	env = append(env,
		"SOLIR_ADAPTER_TEST_HELPER=1",
		"SOLIR_MOCK_MODE="+mode,
		"SOLIR_MOCK_BINARY="+spec.Binary,
		"SOLIR_MOCK_ARGS="+string(argsJSON),
	)
	for k, v := range spec.Env {
		env = append(env, k+"="+v)
	}
	for k, v := range extra {
		env = append(env, k+"="+v)
	}
	cmd.Env = env
	return &sandbox.PreparedCmd{
		Cmd:     cmd,
		Cleanup: func() {},
	}, nil
}

func (d *fakeSandboxDriver) prepareCount() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.specs)
}

func (d *fakeSandboxDriver) lastSpec() sandbox.ExecSpec {
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.specs) == 0 {
		return sandbox.ExecSpec{}
	}
	return d.specs[len(d.specs)-1]
}

func testSecretScrubber(s string) string {
	r := strings.NewReplacer(
		"sk-secret-1234", "[REDACTED]",
		"sk-codex-secret", "[REDACTED]",
		"sk-acp-secret-999", "[REDACTED]",
	)
	return r.Replace(s)
}

func TestClaudeAdapterStreamJSON(t *testing.T) {
	drv := newFakeDriver("claude_stream")
	adapter := NewClaudeAdapter(drv)
	defer func() {
		if err := adapter.Close(); err != nil {
			t.Errorf("close claude adapter: %v", err)
		}
	}()

	var events []CanonicalEvent
	res, err := adapter.RunTurn(context.Background(), TurnRequest{
		SessionID:    "sess-claude-1",
		RunID:        "run-1",
		ToolID:       "claude",
		BinaryPath:   "/usr/local/bin/claude",
		WorkDir:      t.TempDir(),
		Prompt:       "audit repository",
		Model:        "claude-sonnet-4-6",
		Effort:       "high",
		SystemPrompt: "keep strict invariants",
		ScrubFunc:    testSecretScrubber,
	}, func(ev CanonicalEvent) {
		events = append(events, ev)
	})
	if err != nil {
		t.Fatalf("claude RunTurn failed: %v", err)
	}

	assertClaudeStreamSpec(t, drv.lastSpec())
	assertClaudeStreamResult(t, res)
	assertClaudeStreamEvents(t, events)
}

func assertClaudeStreamSpec(t *testing.T, spec sandbox.ExecSpec) {
	t.Helper()
	joined := strings.Join(spec.Args, " ")
	for _, want := range []string{"--output-format stream-json", "--verbose", "--model claude-sonnet-4-6", "--effort high"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("expected %q in claude args, got %v", want, spec.Args)
		}
	}
}

func assertClaudeStreamResult(t *testing.T, res TurnResult) {
	t.Helper()
	if res.Tier != TierStructured {
		t.Fatalf("expected structured tier, got %q", res.Tier)
	}
	if res.InputTokens != 120 || res.OutputTokens != 45 || res.CacheReadTokens != 30 || res.CacheWriteTokens != 10 {
		t.Fatalf("unexpected usage counters: %+v", res)
	}
	if res.CostUSD != 0.0125 {
		t.Fatalf("expected cost 0.0125, got %v", res.CostUSD)
	}
	if strings.Contains(res.Text, "sk-secret-1234") || !strings.Contains(res.Text, "[REDACTED]") {
		t.Fatalf("expected scrubbed result text, got %q", res.Text)
	}
}

func assertClaudeStreamEvents(t *testing.T, events []CanonicalEvent) {
	t.Helper()
	counts := make(map[EventKind]int)
	subStatuses := make([]string, 0, 2)
	var planSteps int
	for _, ev := range events {
		counts[ev.Kind]++
		assertEventNoSecret(t, ev, "sk-secret-1234")
		if ev.Kind == EventPlanUpdated {
			planSteps = len(ev.PlanSteps)
		}
		if ev.Kind == EventSubagentUpdated && ev.Subagent != nil {
			subStatuses = append(subStatuses, ev.Subagent.Status)
		}
	}
	for _, kind := range []EventKind{
		EventTurnStarted,
		EventThinkingDelta,
		EventTextDelta,
		EventPlanUpdated,
		EventSubagentUpdated,
		EventToolCall,
		EventTurnCompleted,
	} {
		if counts[kind] == 0 {
			t.Fatalf("missing expected event kind %q in %+v", kind, counts)
		}
	}
	if planSteps != 2 {
		t.Fatalf("expected 2 TodoWrite plan steps, got %d", planSteps)
	}
	if strings.Join(subStatuses, ",") != "running,completed" {
		t.Fatalf("expected subagent lifecycle running,completed, got %v", subStatuses)
	}
}

func assertEventNoSecret(t *testing.T, ev CanonicalEvent, secret string) {
	t.Helper()
	fields := []string{ev.Text, ev.Title, ev.PlanObjective, ev.ErrMsg}
	for _, st := range ev.PlanSteps {
		fields = append(fields, st.Title)
	}
	if ev.Subagent != nil {
		fields = append(fields, ev.Subagent.Summary)
	}
	if ev.Approval != nil {
		fields = append(fields, ev.Approval.Target, ev.Approval.ImpactScope)
	}
	for _, f := range fields {
		if strings.Contains(f, secret) {
			t.Fatalf("secret %q leaked in event %+v", secret, ev)
		}
	}
}

func TestClaudeAdapterSteerAndInterrupt(t *testing.T) {
	t.Run("live_steer", func(t *testing.T) {
		drv := newFakeDriver("claude_steer")
		adapter := NewClaudeAdapter(drv)
		defer func() {
			if err := adapter.Close(); err != nil {
				t.Errorf("close adapter: %v", err)
			}
		}()

		readyCh := make(chan struct{}, 1)
		errCh := make(chan error, 1)
		resCh := make(chan TurnResult, 1)

		go func() {
			res, err := adapter.RunTurn(context.Background(), TurnRequest{
				SessionID:  "sess-steer",
				ToolID:     "claude",
				BinaryPath: "/usr/local/bin/claude",
				WorkDir:    t.TempDir(),
				Prompt:     "start work",
			}, func(ev CanonicalEvent) {
				if ev.Kind == EventTextDelta && ev.Text == "READY" {
					readyCh <- struct{}{}
				}
			})
			resCh <- res
			errCh <- err
		}()

		<-readyCh
		if err := adapter.Steer("sess-steer", "prioritize unit tests"); err != nil {
			t.Fatalf("Steer failed: %v", err)
		}
		if err := <-errCh; err != nil {
			t.Fatalf("RunTurn failed: %v", err)
		}
		res := <-resCh
		if !strings.Contains(res.Text, "STEERED:prioritize unit tests") {
			t.Fatalf("expected steered text in result, got %q", res.Text)
		}
	})

	t.Run("interrupt_and_singleshot_steer_unsupported", func(t *testing.T) {
		drv := newFakeDriver("claude_hang")
		adapter := NewClaudeAdapterWithStdinStream(drv, false)
		defer func() {
			if err := adapter.Close(); err != nil {
				t.Errorf("close adapter: %v", err)
			}
		}()

		blockingCh := make(chan struct{}, 1)
		errCh := make(chan error, 1)

		go func() {
			_, err := adapter.RunTurn(context.Background(), TurnRequest{
				SessionID:  "sess-int",
				ToolID:     "claude",
				BinaryPath: "/usr/local/bin/claude",
				WorkDir:    t.TempDir(),
				Prompt:     "long task",
			}, func(ev CanonicalEvent) {
				if ev.Kind == EventTextDelta && ev.Text == "BLOCKING" {
					blockingCh <- struct{}{}
				}
			})
			errCh <- err
		}()

		<-blockingCh
		if err := adapter.Steer("sess-int", "follow up"); !errors.Is(err, ErrSteerNotSupported) {
			t.Fatalf("expected ErrSteerNotSupported in single-shot mode, got %v", err)
		}
		if err := adapter.Interrupt("sess-int"); err != nil {
			t.Fatalf("Interrupt failed: %v", err)
		}
		if err := <-errCh; !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled after Interrupt, got %v", err)
		}
	})
}

func TestCodexAppServerRoundTrip(t *testing.T) {
	drv := newFakeDriver("codex_appserver")
	adapter := NewCodexAppServerAdapter(drv)
	defer func() {
		if err := adapter.Close(); err != nil {
			t.Errorf("close codex adapter: %v", err)
		}
	}()

	workDir := t.TempDir()
	approvalSeen := make(chan ApprovalPrompt, 1)
	steeredSeen := make(chan struct{}, 1)
	var eventsMu sync.Mutex
	var events []CanonicalEvent

	type turnOutcome struct {
		res TurnResult
		err error
	}
	doneCh := make(chan turnOutcome, 1)

	go func() {
		res, err := adapter.RunTurn(context.Background(), TurnRequest{
			SessionID:  "sess-codex-1",
			RunID:      "run-codex-1",
			ToolID:     "codex",
			BinaryPath: "/usr/local/bin/codex",
			WorkDir:    workDir,
			Prompt:     "implement feature",
			Model:      "gpt-5.4-codex",
			ScrubFunc:  testSecretScrubber,
		}, func(ev CanonicalEvent) {
			eventsMu.Lock()
			events = append(events, ev)
			eventsMu.Unlock()
			if ev.Kind == EventApprovalNeeded && ev.Approval != nil {
				approvalSeen <- *ev.Approval
			}
			if ev.Kind == EventTextDelta && strings.Contains(ev.Text, "STEERED:") {
				steeredSeen <- struct{}{}
			}
		})
		doneCh <- turnOutcome{res: res, err: err}
	}()

	approval := <-approvalSeen
	if strings.Contains(approval.Target, "sk-codex-secret") || !strings.Contains(approval.Target, "[REDACTED]") {
		t.Fatalf("expected scrubbed approval target, got %+v", approval)
	}
	if err := adapter.Steer("sess-codex-1", "switch to minimal patch"); err != nil {
		t.Fatalf("codex live Steer failed: %v", err)
	}
	<-steeredSeen
	if err := adapter.Interrupt("sess-codex-1"); err != nil {
		t.Fatalf("codex live Interrupt failed: %v", err)
	}

	out := <-doneCh
	if out.err != nil {
		t.Fatalf("codex RunTurn failed: %v", out.err)
	}
	assertCodexRoundTrip(t, drv.lastSpec(), out.res, events)

	res2, err := adapter.RunTurn(context.Background(), TurnRequest{
		SessionID:  "sess-codex-1",
		RunID:      "run-codex-2",
		ToolID:     "codex",
		BinaryPath: "/usr/local/bin/codex",
		WorkDir:    workDir,
		Prompt:     "quick follow up",
		Model:      "gpt-5.4-codex",
	}, nil)
	if err != nil {
		t.Fatalf("codex second turn failed: %v", err)
	}
	if res2.Text != "Quick reply" {
		t.Fatalf("expected Quick reply on cached thread turn, got %q", res2.Text)
	}
	if drv.prepareCount() != 1 {
		t.Fatalf("expected single reused codex app-server worker, got %d prepares", drv.prepareCount())
	}
}

func assertCodexRoundTrip(t *testing.T, spec sandbox.ExecSpec, res TurnResult, events []CanonicalEvent) {
	t.Helper()
	if strings.Join(spec.Args, " ") != "app-server --listen stdio://" {
		t.Fatalf("unexpected codex args: %v", spec.Args)
	}
	if res.InputTokens != 200 || res.OutputTokens != 80 || res.CacheReadTokens != 50 {
		t.Fatalf("unexpected codex usage: %+v", res)
	}
	if !strings.Contains(res.Text, "STEERED:switch to minimal patch") {
		t.Fatalf("missing steered chunk in codex result: %q", res.Text)
	}
	seen := make(map[EventKind]int)
	for _, ev := range events {
		seen[ev.Kind]++
		assertEventNoSecret(t, ev, "sk-codex-secret")
	}
	for _, kind := range []EventKind{
		EventTurnStarted,
		EventThinkingDelta,
		EventTextDelta,
		EventPlanUpdated,
		EventDiff,
		EventApprovalNeeded,
		EventTurnCompleted,
	} {
		if seen[kind] == 0 {
			t.Fatalf("missing codex event kind %q in %+v", kind, seen)
		}
	}
}

func TestACPResumesOnlyInOriginalWorkspace(t *testing.T) {
	drv := newFakeDriver("acp_isolation")
	pool := NewACPPool(drv)
	defer func() {
		if err := pool.Close(); err != nil {
			t.Errorf("close acp pool: %v", err)
		}
	}()
	req := TurnRequest{SessionID: "thread", ToolID: "agy", BinaryPath: "/usr/local/bin/agy", WorkDir: t.TempDir(), Prompt: "single-history", ResumePrompt: "single-new"}
	for _, expected := range []string{"single-history-reply", "single-new-reply", "single-history-reply"} {
		res, err := pool.RunTurn(t.Context(), req, nil)
		if err != nil || res.Text != expected {
			t.Fatalf("got %q, expected %q: %v", res.Text, expected, err)
		}
		if expected == "single-new-reply" {
			req.WorkDir = t.TempDir()
		}
	}
}

func TestACPPoolConcurrentIsolation(t *testing.T) {
	drv := newFakeDriver("acp_isolation")
	pool := NewACPPool(drv)
	defer func() {
		if err := pool.Close(); err != nil {
			t.Errorf("close acp pool: %v", err)
		}
	}()

	workDir := t.TempDir()
	var alphaEvents, betaEvents []CanonicalEvent
	var wg sync.WaitGroup
	errs := make(chan error, 2)

	wg.Add(2)
	go func() {
		defer wg.Done()
		_, err := pool.RunTurn(context.Background(), TurnRequest{
			SessionID:  "sess-alpha",
			ToolID:     "gemini",
			BinaryPath: "/usr/local/bin/gemini",
			WorkDir:    workDir,
			Prompt:     "alpha",
		}, func(ev CanonicalEvent) {
			alphaEvents = append(alphaEvents, ev)
		})
		errs <- err
	}()
	go func() {
		defer wg.Done()
		_, err := pool.RunTurn(context.Background(), TurnRequest{
			SessionID:  "sess-beta",
			ToolID:     "gemini",
			BinaryPath: "/usr/local/bin/gemini",
			WorkDir:    workDir,
			Prompt:     "beta",
		}, func(ev CanonicalEvent) {
			betaEvents = append(betaEvents, ev)
		})
		errs <- err
	}()
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("concurrent ACP turn failed: %v", err)
		}
	}
	if drv.prepareCount() != 1 {
		t.Fatalf("expected 1 pooled ACP worker for concurrent sessions, got %d", drv.prepareCount())
	}
	assertACPSessionIsolated(t, "alpha", "beta", alphaEvents)
	assertACPSessionIsolated(t, "beta", "alpha", betaEvents)
}

func assertACPSessionIsolated(t *testing.T, ownTag, foreignTag string, events []CanonicalEvent) {
	t.Helper()
	ownHits := 0
	approvals := 0
	userInputs := 0
	for _, ev := range events {
		var combined strings.Builder
		combined.WriteString(ev.Text + " " + ev.Title)
		if ev.Approval != nil {
			approvals++
			combined.WriteString(" " + ev.Approval.Target + " " + ev.Approval.Kind)
		}
		if ev.UserInput != nil {
			userInputs++
			for _, q := range ev.UserInput.Questions {
				combined.WriteString(" " + q.Question + " " + q.Header)
			}
		}
		if strings.Contains(combined.String(), foreignTag) {
			t.Fatalf("session %s received cross-talk from %s in event %+v", ownTag, foreignTag, ev)
		}
		if strings.Contains(combined.String(), ownTag) {
			ownHits++
		}
	}
	if ownHits == 0 {
		t.Fatalf("session %s received no own events", ownTag)
	}
	if approvals < 1 || userInputs < 1 {
		t.Fatalf("expected permission approval and elicitation user input for %s, got approvals=%d userInputs=%d", ownTag, approvals, userInputs)
	}
}

func TestACPPoolBackpressureCap(t *testing.T) {
	q := newBoundedQueue[int](maxPausedEvents)
	dropped := 0
	for i := range 400 {
		if q.push(i, false) {
			dropped++
		}
	}
	if q.push(9999, true) {
		dropped++
	}
	if dropped != 145 {
		t.Fatalf("expected 145 evictions, got %d", dropped)
	}
	var got []int
	q.closeWithErr(nil)
	for {
		val, ok, err := q.pop(context.Background())
		if err != nil || !ok {
			break
		}
		got = append(got, val)
	}
	if len(got) != maxPausedEvents || got[len(got)-1] != 9999 {
		t.Fatalf("expected %d buffered items ending in terminal 9999, got len=%d last=%d", maxPausedEvents, len(got), got[len(got)-1])
	}

	drv := newFakeDriver("acp_backpressure")
	pool := NewACPPool(drv)
	defer func() {
		if err := pool.Close(); err != nil {
			t.Errorf("close acp pool: %v", err)
		}
	}()

	workDir := t.TempDir()
	pausedCh := make(chan struct{})
	unblockCh := make(chan struct{})
	var pauseOnce sync.Once
	var deltaCount int
	var sawCompleted bool
	floodDone := make(chan error, 1)

	go func() {
		_, err := pool.RunTurn(context.Background(), TurnRequest{
			SessionID:  "sess-flood",
			ToolID:     "opencode",
			BinaryPath: "/usr/local/bin/opencode",
			WorkDir:    workDir,
			Prompt:     "flood",
		}, func(ev CanonicalEvent) {
			if ev.Kind == EventTextDelta {
				pauseOnce.Do(func() {
					close(pausedCh)
					<-unblockCh
				})
				deltaCount++
			}
			if ev.Kind == EventTurnCompleted {
				sawCompleted = true
			}
		})
		floodDone <- err
	}()

	<-pausedCh
	barrierRes, err := pool.RunTurn(context.Background(), TurnRequest{
		SessionID:  "sess-barrier",
		ToolID:     "opencode",
		BinaryPath: "/usr/local/bin/opencode",
		WorkDir:    workDir,
		Prompt:     "barrier",
	}, nil)
	if err != nil {
		t.Fatalf("barrier turn failed while flood session paused: %v", err)
	}
	if barrierRes.Text != "barrier-ok" {
		t.Fatalf("unexpected barrier result: %q", barrierRes.Text)
	}

	close(unblockCh)
	if err := <-floodDone; err != nil {
		t.Fatalf("flood turn failed: %v", err)
	}
	if !sawCompleted {
		t.Fatalf("expected terminal EventTurnCompleted despite backpressure flood")
	}
	if deltaCount > maxPausedEvents+1 {
		t.Fatalf("expected deltaCount <= %d due to backpressure cap, got %d", maxPausedEvents+1, deltaCount)
	}
}

func TestACPPoolStderrScrubCancelAndRetire(t *testing.T) {
	t.Run("stderr_secret_scrubbing", func(t *testing.T) {
		drv := newFakeDriver("acp_stderr_crash")
		pool := NewACPPool(drv)
		defer func() {
			if err := pool.Close(); err != nil {
				t.Errorf("close acp pool: %v", err)
			}
		}()

		_, err := pool.RunTurn(context.Background(), TurnRequest{
			SessionID:  "sess-crash",
			ToolID:     "pi",
			BinaryPath: "/usr/local/bin/pi",
			WorkDir:    t.TempDir(),
			Prompt:     "boom",
			ScrubFunc:  testSecretScrubber,
		}, nil)
		if err == nil {
			t.Fatalf("expected error from crashing ACP worker")
		}
		if strings.Contains(err.Error(), "sk-acp-secret-999") {
			t.Fatalf("stderr secret leaked in error: %v", err)
		}
		if !strings.Contains(err.Error(), "[REDACTED]") {
			t.Fatalf("expected redacted marker in stderr crash error, got: %v", err)
		}
	})

	t.Run("session_cancel_interrupt", func(t *testing.T) {
		drv := newFakeDriver("acp_cancel")
		pool := NewACPPool(drv)
		defer func() {
			if err := pool.Close(); err != nil {
				t.Errorf("close acp pool: %v", err)
			}
		}()

		workingCh := make(chan struct{}, 1)
		doneCh := make(chan error, 1)
		go func() {
			_, err := pool.RunTurn(context.Background(), TurnRequest{
				SessionID:  "sess-cancel",
				ToolID:     "gemini",
				BinaryPath: "/usr/local/bin/gemini",
				WorkDir:    t.TempDir(),
				Prompt:     "work",
			}, func(ev CanonicalEvent) {
				if ev.Kind == EventTextDelta && ev.Text == "WORKING" {
					workingCh <- struct{}{}
				}
			})
			doneCh <- err
		}()

		<-workingCh
		if err := pool.Interrupt("sess-cancel"); err != nil {
			t.Fatalf("ACP Interrupt failed: %v", err)
		}
		if err := <-doneCh; !errors.Is(err, context.Canceled) {
			t.Fatalf("ACP cancelled turn returned unexpected error: %v", err)
		}
	})

	t.Run("worker_retirement_on_exit", func(t *testing.T) {
		counterFile := filepath.Join(t.TempDir(), "spawn_count")
		drv := newFakeDriver("acp_retire_once")
		drv.extraEnv = map[string]string{"SOLIR_MOCK_COUNTER_FILE": counterFile}
		pool := NewACPPool(drv)
		defer func() {
			if err := pool.Close(); err != nil {
				t.Errorf("close acp pool: %v", err)
			}
		}()

		workDir := t.TempDir()
		_, err := pool.RunTurn(context.Background(), TurnRequest{
			SessionID:  "sess-retire",
			ToolID:     "gemini",
			BinaryPath: "/usr/local/bin/gemini",
			WorkDir:    workDir,
			Prompt:     "first",
		}, nil)
		if err == nil {
			t.Fatalf("expected first turn to fail on worker crash")
		}

		res, err := pool.RunTurn(context.Background(), TurnRequest{
			SessionID:  "sess-retire",
			ToolID:     "gemini",
			BinaryPath: "/usr/local/bin/gemini",
			WorkDir:    workDir,
			Prompt:     "second",
		}, nil)
		if err != nil {
			t.Fatalf("expected second turn to recover with fresh worker, got: %v", err)
		}
		if res.Text != "RECOVERED" {
			t.Fatalf("expected RECOVERED text, got %q", res.Text)
		}
		if drv.prepareCount() != 2 {
			t.Fatalf("expected 2 worker spawns after retirement, got %d", drv.prepareCount())
		}
		if retired := pool.RetireIdle(0); retired != 1 {
			t.Fatalf("expected RetireIdle to retire 1 idle worker, got %d", retired)
		}
	})
}

func TestRouterAutoNegotiationAndFallback(t *testing.T) {
	drv := &fakeSandboxDriver{
		mode: "acp_isolation",
		modeByID: map[string]string{
			"/bin/claude": "claude_stream",
			"/bin/codex":  "codex_appserver",
			"/bin/gemini": "acp_isolation",
		},
	}
	router := NewRouter(drv)
	defer func() {
		if err := router.Close(); err != nil {
			t.Errorf("close router: %v", err)
		}
	}()

	for _, tool := range []string{"claude", "codex", "gemini", "opencode", "pi"} {
		if tier := router.TierForTool(tool); tier != TierStructured {
			t.Fatalf("expected %s to negotiate TierStructured, got %q", tool, tier)
		}
	}
	if tier := router.TierForTool("arbitrary-cli"); tier != TierPTYFallback {
		t.Fatalf("expected arbitrary-cli to negotiate TierPTYFallback, got %q", tier)
	}
	for _, id := range []string{"qwen", "grok"} {
		adapter, ok := router.adapterForTool(id)
		if _, oneshot := adapter.(*CLIOneShotAdapter); !ok || !oneshot {
			t.Fatalf("expected %s to use the one-shot adapter, got %T", id, adapter)
		}
	}

	fallbackRes, err := router.RunTurn(context.Background(), TurnRequest{
		SessionID:  "sess-fallback",
		ToolID:     "arbitrary-cli",
		BinaryPath: "/bin/arbitrary",
		WorkDir:    t.TempDir(),
		Prompt:     "hello",
	}, nil)
	if !errors.Is(err, ErrFallbackPTY) || fallbackRes.Tier != TierPTYFallback {
		t.Fatalf("expected ErrFallbackPTY with TierPTYFallback, got tier=%q err=%v", fallbackRes.Tier, err)
	}

	claudeRes, err := router.RunTurn(context.Background(), TurnRequest{
		SessionID:  "sess-r-claude",
		ToolID:     "claude",
		BinaryPath: "/bin/claude",
		WorkDir:    t.TempDir(),
		Prompt:     "hi claude",
		ScrubFunc:  testSecretScrubber,
	}, nil)
	if err != nil || claudeRes.Tier != TierStructured {
		t.Fatalf("router claude turn failed: res=%+v err=%v", claudeRes, err)
	}

	codexRes, err := router.RunTurn(context.Background(), TurnRequest{
		SessionID:  "sess-r-codex",
		ToolID:     "codex",
		BinaryPath: "/bin/codex",
		WorkDir:    t.TempDir(),
		Prompt:     "quick codex",
	}, nil)
	if err != nil || codexRes.Text != "Quick reply" {
		t.Fatalf("router codex turn failed: res=%+v err=%v", codexRes, err)
	}

	acpRes, err := router.RunTurn(context.Background(), TurnRequest{
		SessionID:  "sess-r-gemini",
		ToolID:     "gemini",
		BinaryPath: "/bin/gemini",
		WorkDir:    t.TempDir(),
		Prompt:     "single",
	}, nil)
	if err != nil || acpRes.Tier != TierStructured || acpRes.Text != "single-reply" {
		t.Fatalf("router gemini ACP turn failed: res=%+v err=%v", acpRes, err)
	}

	if err := router.CompactThread(context.Background(), "claude", "sess-r-claude"); !errors.Is(err, ErrSessionNotActive) {
		t.Fatalf("expected no retained session without a runtime session ID, got %v", err)
	}
}

func TestCLIOneShotAdapterEmitsCanonicalEventsAndScrubs(t *testing.T) {
	drv := &fakeSandboxDriver{mode: "oneshot_echo"}
	router := NewRouter(drv)
	defer func() {
		if err := router.Close(); err != nil {
			t.Errorf("close router: %v", err)
		}
	}()

	var events []CanonicalEvent
	res, err := router.RunTurn(context.Background(), TurnRequest{
		SessionID:  "sess-grok-1",
		RunID:      "run-grok-1",
		ToolID:     "grok",
		BinaryPath: "/bin/grok",
		WorkDir:    t.TempDir(),
		Prompt:     "ping",
		Model:      "grok-code",
		ScrubFunc:  testSecretScrubber,
	}, func(ev CanonicalEvent) {
		events = append(events, ev)
	})
	if err != nil {
		t.Fatalf("oneshot RunTurn failed: %v", err)
	}
	if strings.Contains(res.Text, "sk-secret-1234") || !strings.Contains(res.Text, "[REDACTED]") {
		t.Fatalf("expected scrubbed output, got %q", res.Text)
	}
	if len(events) < 3 || events[0].Kind != EventTurnStarted || events[len(events)-1].Kind != EventTurnCompleted {
		t.Fatalf("unexpected oneshot events: %+v", events)
	}
}

func TestHelperMockAdapterProcess(t *testing.T) {
	if os.Getenv("SOLIR_ADAPTER_TEST_HELPER") != "1" {
		return
	}
	runMockHelperProcess(os.Getenv("SOLIR_MOCK_MODE"))
	os.Exit(0)
}

func runMockHelperProcess(mode string) {
	switch mode {
	case "claude_stream":
		mockClaudeStream()
	case "claude_steer":
		mockClaudeSteer()
	case "claude_hang":
		mockClaudeHang()
	case "claude_parity_control":
		mockClaudeParityControl()
	case "codex_appserver":
		mockCodexAppServer()
	case "codex_excess":
		mockCodexOversize()
	case "acp_config":
		mockACPConfig()
	case "claude_checkpoint":
		mockClaudeCheckpoint()
	case "acp_isolation":
		mockACPIsolation()
	case "acp_backpressure":
		mockACPBackpressure()
	case "acp_stderr_crash":
		mockACPStderrCrash()
	case "acp_cancel":
		mockACPCancel()
	case "acp_retire_once":
		mockACPRetireOnce()
	case "agy_acp_full":
		runMockAgyACPFullServer()
	case "oneshot_echo":
		_, _ = io.WriteString(os.Stdout, "oneshot ok sk-secret-1234\n")
	default:
		os.Exit(2)
	}
}

func writeMockLine(v any) {
	raw, err := json.Marshal(v)
	if err != nil {
		os.Exit(3)
	}
	raw = append(raw, '\n')
	if _, err := os.Stdout.Write(raw); err != nil {
		os.Exit(3)
	}
}

func mockClaudeStream() {
	sc := bufio.NewScanner(os.Stdin)
	if !sc.Scan() {
		os.Exit(4)
	}
	if _, err := io.WriteString(os.Stderr, "claude stderr leaked sk-secret-1234\n"); err != nil {
		os.Exit(4)
	}
	lines := []string{
		`{"type":"system","subtype":"init","model":"claude-sonnet-4-6"}`,
		`{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"Inspecting sk-secret-1234"}}}`,
		`{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello "}}`,
		`{"type":"content_block_delta","delta":{"type":"text_delta","text":"from Claude with sk-secret-1234"}}`,
		`{"type":"assistant","message":{"model":"claude-sonnet-4-6","content":[{"type":"text","text":"Hello from Claude with sk-secret-1234"},{"type":"tool_use","id":"todo-1","name":"TodoWrite","input":{"todos":[{"id":"1","content":"Audit sk-secret-1234","status":"completed"},{"id":"2","content":"Ship adapters","status":"in_progress"}]}},{"type":"tool_use","id":"task-1","name":"Task","input":{"description":"Research sk-secret-1234","subagent_type":"research","model":"claude-haiku-4-5"}},{"type":"tool_use","id":"read-1","name":"Read","input":{"path":"sk-secret-1234.go"}}]}}`,
		`{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"task-1","content":"Finished scan of sk-secret-1234","is_error":false}]}}`,
		`{"type":"result","subtype":"success","is_error":false,"result":"Hello from Claude with sk-secret-1234","total_cost_usd":0.0125,"usage":{"input_tokens":120,"output_tokens":45,"cache_read_input_tokens":30,"cache_creation_input_tokens":10}}`,
	}
	for _, l := range lines {
		if _, err := fmt.Fprintln(os.Stdout, l); err != nil {
			os.Exit(4)
		}
	}
}

func mockClaudeSteer() {
	sc := bufio.NewScanner(os.Stdin)
	if !sc.Scan() {
		os.Exit(5)
	}
	writeMockLine(map[string]any{
		"type":  "content_block_delta",
		"delta": map[string]any{"type": "text_delta", "text": "READY"},
	})
	if !sc.Scan() {
		os.Exit(5)
	}
	var steerMsg claudeUserLine
	if err := json.Unmarshal(sc.Bytes(), &steerMsg); err != nil {
		os.Exit(5)
	}
	text, ok := steerMsg.Message.Content.(string)
	if !ok {
		os.Exit(5)
	}
	out := " STEERED:" + text
	writeMockLine(map[string]any{
		"type":  "content_block_delta",
		"delta": map[string]any{"type": "text_delta", "text": out},
	})
	writeMockLine(map[string]any{
		"type":   "result",
		"result": "READY" + out,
		"usage":  map[string]any{"input_tokens": 10, "output_tokens": 5},
	})
}

func mockClaudeHang() {
	writeMockLine(map[string]any{
		"type":  "content_block_delta",
		"delta": map[string]any{"type": "text_delta", "text": "BLOCKING"},
	})
	select {}
}

func mockCodexAppServer() {
	sc := bufio.NewScanner(os.Stdin)
	threadStarts := 0
	for sc.Scan() {
		var env jsonRPCEnvelope
		if err := json.Unmarshal(sc.Bytes(), &env); err != nil {
			continue
		}
		handleMockCodexMethod(env, &threadStarts)
	}
}

func handleMockCodexMethod(env jsonRPCEnvelope, threadStarts *int) {
	switch env.Method {
	case "initialize":
		writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"serverInfo": map[string]string{"name": "mock-codex"}}})
	case "initialized":
		return
	case "thread/memoryMode/set", "thread/memory/read":
		var params map[string]string
		if json.Unmarshal(env.Params, &params) != nil || params["threadId"] != "thr-100" || (env.Method == "thread/memoryMode/set" && params["mode"] != "enabled") {
			os.Exit(10)
		}
		writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]string{"summary": "test summary"}})
	case "thread/backgroundTerminals/list":
		mockProcessList(env)
	case "thread/backgroundTerminals/terminate":
		mockProcessStop(env)
	case "accountSession/list":
		writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"activeSessionId": "a", "sessions": []any{map[string]any{"sessionId": "a", "isActive": true, "userId": "actor", "selectedWorkspaceAccountId": "team"}}}})
	case "thread/resume", "thread/fork":
		var p codexContinueParams
		if json.Unmarshal(env.Params, &p) != nil || p.ThreadID != "thr-100" || !p.ExcludeTurns {
			os.Exit(8)
		}
		id := p.ThreadID
		if env.Method == "thread/fork" {
			if p.LastTurnID != "trn-200" {
				os.Exit(9)
			}
			id = "thr-fork"
		}
		writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"thread": map[string]string{"id": id}}})
	case "thread/turns/list":
		writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"data": []any{map[string]string{"id": "trn-200", "status": "completed"}}}})
	case "thread/start":
		*threadStarts++
		if *threadStarts > 1 {
			writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Error: &jsonRPCError{Code: -32000, Message: "duplicate thread/start"}})
			return
		}
		writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"thread": map[string]string{"id": "thr-100"}}})
	case "turn/start":
		handleMockCodexTurnStart(env)
	case "turn/steer":
		handleMockCodexTurnSteer(env)
	case "turn/interrupt":
		handleMockCodexTurnInterrupt(env)
	}
}

func handleMockCodexTurnStart(env jsonRPCEnvelope) {
	var p codexTurnStartParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		os.Exit(6)
	}
	writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"turn": map[string]string{"id": "trn-200"}}})
	if len(p.Input) > 0 && strings.Contains(p.Input[0].Text, "quick") {
		reply, ok := strings.CutPrefix(p.Input[0].Text, "quick:")
		if !ok {
			reply = "Quick reply"
		}
		writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "item/agentMessage/delta", Params: map[string]any{"threadId": p.ThreadID, "delta": reply}})
		writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "turn/completed", Params: map[string]any{"threadId": p.ThreadID, "status": "completed"}})
		return
	}
	writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "item/reasoning/delta", Params: map[string]any{"threadId": p.ThreadID, "delta": "Thinking sk-codex-secret"}})
	writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "item/agentMessage/delta", Params: map[string]any{"threadId": p.ThreadID, "delta": "Initial chunk "}})
	writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "item/plan/delta", Params: map[string]any{
		"threadId": p.ThreadID,
		"steps":    []map[string]string{{"id": "1", "title": "Plan A", "status": "completed"}},
	}})
	writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "turn/diff/updated", Params: map[string]any{"threadId": p.ThreadID, "diff": "+diff sk-codex-secret"}})
	writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "thread/tokenUsage/updated", Params: map[string]any{
		"threadId": p.ThreadID,
		"tokenUsage": map[string]any{
			"total": map[string]any{"inputTokens": 200, "outputTokens": 80, "cachedInputTokens": 50, "costUsd": 0.02},
		},
	}})
	writeMockLine(map[string]any{
		"jsonrpc": "2.0",
		"id":      "apr-rpc-1",
		"method":  "item/commandExecution/requestApproval",
		"params": map[string]any{
			"threadId":  p.ThreadID,
			"requestId": "apr-1",
			"command":   "deploy --token sk-codex-secret",
			"cwd":       "/workspace",
		},
	})
}

func handleMockCodexTurnSteer(env jsonRPCEnvelope) {
	var p codexTurnSteerParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		os.Exit(6)
	}
	if p.ThreadID != "thr-100" || p.ExpectedTurnID != "trn-200" {
		writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Error: &jsonRPCError{Code: -32602, Message: "mismatched steer ids"}})
		return
	}
	writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]bool{"ok": true}})
	text := ""
	if len(p.Input) > 0 {
		text = p.Input[0].Text
	}
	writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "item/agentMessage/delta", Params: map[string]any{
		"threadId": p.ThreadID,
		"delta":    "STEERED:" + text,
	}})
}

func handleMockCodexTurnInterrupt(env jsonRPCEnvelope) {
	var p codexTurnInterruptParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		os.Exit(6)
	}
	if p.ThreadID != "thr-100" || p.TurnID != "trn-200" {
		writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Error: &jsonRPCError{Code: -32602, Message: "mismatched interrupt ids"}})
		return
	}
	writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]bool{"ok": true}})
	writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "turn/completed", Params: map[string]any{
		"threadId": p.ThreadID,
		"turn":     map[string]string{"id": p.TurnID, "status": "interrupted"},
	}})
}

type mockBufferedPrompt struct {
	id        json.RawMessage
	sessionID string
	tag       string
}

func mockACPIsolation() {
	sc := bufio.NewScanner(os.Stdin)
	nextSession := 0
	var buffered []mockBufferedPrompt
	for sc.Scan() {
		var env jsonRPCEnvelope
		if err := json.Unmarshal(sc.Bytes(), &env); err != nil {
			continue
		}
		switch env.Method {
		case "initialize":
			writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"protocolVersion": 1}})
		case "session/new":
			nextSession++
			writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]string{"sessionId": fmt.Sprintf("acp-%d", nextSession)}})
		case "session/prompt":
			buffered = handleMockACPPrompt(env, buffered)
		}
	}
}

func handleMockACPPrompt(env jsonRPCEnvelope, buffered []mockBufferedPrompt) []mockBufferedPrompt {
	var p acpSessionPromptParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		os.Exit(7)
	}
	tag := ""
	if len(p.Prompt) > 0 {
		tag = p.Prompt[0].Text
	}
	if strings.HasPrefix(tag, "single") {
		writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "session/update", Params: map[string]any{
			"sessionId": p.SessionID,
			"update":    map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]string{"type": "text", "text": tag + "-reply"}},
		}})
		writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"stopReason": "end_turn"}})
		return buffered
	}
	buffered = append(buffered, mockBufferedPrompt{id: env.ID, sessionID: p.SessionID, tag: tag})
	if len(buffered) < 2 {
		return buffered
	}
	emitInterleavedACP(buffered[0], buffered[1])
	return nil
}

func emitInterleavedACP(a, b mockBufferedPrompt) {
	for _, item := range []mockBufferedPrompt{a, b} {
		writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "session/update", Params: map[string]any{
			"sessionId": item.sessionID,
			"update":    map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]string{"type": "text", "text": item.tag + "-chunk-1"}},
		}})
		writeMockLine(map[string]any{
			"jsonrpc": "2.0",
			"id":      "perm-" + item.tag,
			"method":  "session/request_permission",
			"params": map[string]any{
				"sessionId": item.sessionID,
				"requestId": "perm-" + item.tag,
				"toolCall":  map[string]any{"toolCallId": "tc-" + item.tag, "title": item.tag + "-permission", "kind": "execute"},
			},
		})
		writeMockLine(map[string]any{
			"jsonrpc": "2.0",
			"id":      "elicit-" + item.tag,
			"method":  "elicitation/create",
			"params": map[string]any{
				"sessionId":     item.sessionID,
				"elicitationId": "elicit-" + item.tag,
				"message":       item.tag + "-question",
			},
		})
		writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "session/update", Params: map[string]any{
			"sessionId": item.sessionID,
			"update":    map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]string{"type": "text", "text": item.tag + "-chunk-2"}},
		}})
		writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: item.id, Result: map[string]any{"stopReason": "end_turn"}})
	}
}

func mockACPBackpressure() {
	sc := bufio.NewScanner(os.Stdin)
	nextSession := 0
	for sc.Scan() {
		var env jsonRPCEnvelope
		if err := json.Unmarshal(sc.Bytes(), &env); err != nil {
			continue
		}
		switch env.Method {
		case "initialize":
			writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"protocolVersion": 1}})
		case "session/new":
			nextSession++
			writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]string{"sessionId": fmt.Sprintf("bp-%d", nextSession)}})
		case "session/prompt":
			handleMockBackpressurePrompt(env)
		}
	}
}

func handleMockBackpressurePrompt(env jsonRPCEnvelope) {
	var p acpSessionPromptParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		os.Exit(8)
	}
	if len(p.Prompt) > 0 && p.Prompt[0].Text == "flood" {
		for i := range 350 {
			writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "session/update", Params: map[string]any{
				"sessionId": p.SessionID,
				"update":    map[string]any{"sessionUpdate": "agent_message_chunk", "text": fmt.Sprintf("d-%d;", i)},
			}})
		}
		writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"stopReason": "end_turn"}})
		return
	}
	writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "session/update", Params: map[string]any{
		"sessionId": p.SessionID,
		"update":    map[string]any{"sessionUpdate": "agent_message_chunk", "text": "barrier-ok"},
	}})
	writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"stopReason": "end_turn"}})
}

func mockACPStderrCrash() {
	sc := bufio.NewScanner(os.Stdin)
	for sc.Scan() {
		var env jsonRPCEnvelope
		if err := json.Unmarshal(sc.Bytes(), &env); err != nil {
			continue
		}
		switch env.Method {
		case "initialize":
			writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"protocolVersion": 1}})
		case "session/new":
			writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]string{"sessionId": "acp-crash-1"}})
		case "session/prompt":
			if _, err := io.WriteString(os.Stderr, "acp stderr leak sk-acp-secret-999\n"); err != nil {
				os.Exit(9)
			}
			os.Exit(1)
		}
	}
}

func mockACPCancel() {
	sc := bufio.NewScanner(os.Stdin)
	var pendingID json.RawMessage
	for sc.Scan() {
		var env jsonRPCEnvelope
		if err := json.Unmarshal(sc.Bytes(), &env); err != nil {
			continue
		}
		switch env.Method {
		case "initialize":
			writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"protocolVersion": 1}})
		case "session/new":
			writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]string{"sessionId": "acp-cancel-1"}})
		case "session/prompt":
			pendingID = env.ID
			writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "session/update", Params: map[string]any{
				"sessionId": "acp-cancel-1",
				"update":    map[string]any{"sessionUpdate": "agent_message_chunk", "text": "WORKING"},
			}})
		case "session/cancel":
			writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: pendingID, Result: map[string]any{"stopReason": "cancelled"}})
		}
	}
}

func mockACPRetireOnce() {
	count := bumpCounterFile(os.Getenv("SOLIR_MOCK_COUNTER_FILE"))
	sc := bufio.NewScanner(os.Stdin)
	for sc.Scan() {
		var env jsonRPCEnvelope
		if err := json.Unmarshal(sc.Bytes(), &env); err != nil {
			continue
		}
		switch env.Method {
		case "initialize":
			writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"protocolVersion": 1}})
		case "session/new":
			writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]string{"sessionId": fmt.Sprintf("acp-retire-%d", count)}})
		case "session/prompt":
			if count == 1 {
				os.Exit(1)
			}
			writeMockLine(jsonRPCNotification{JSONRPC: "2.0", Method: "session/update", Params: map[string]any{
				"sessionId": fmt.Sprintf("acp-retire-%d", count),
				"update":    map[string]any{"sessionUpdate": "agent_message_chunk", "text": "RECOVERED"},
			}})
			writeMockLine(jsonRPCResponse{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"stopReason": "end_turn"}})
		}
	}
}

func bumpCounterFile(path string) int {
	n := 0
	if raw, err := os.ReadFile(path); err == nil {
		if parsed, convErr := strconv.Atoi(strings.TrimSpace(string(raw))); convErr == nil {
			n = parsed
		}
	}
	n++
	if err := os.WriteFile(path, []byte(strconv.Itoa(n)), 0o600); err != nil {
		os.Exit(10)
	}
	return n
}
