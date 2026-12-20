package automations

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"go.uber.org/goleak"
)

func TestMain(m *testing.M) {
	goleak.VerifyTestMain(m)
}

type spySandboxDriver struct {
	inner        sandbox.Driver
	prepareCalls atomic.Int32
}

func newSpySandboxDriver() *spySandboxDriver {
	return &spySandboxDriver{inner: sandbox.NewDefaultDriver()}
}

func (d *spySandboxDriver) Kind() sandbox.DriverKind {
	return d.inner.Kind()
}

func (d *spySandboxDriver) Prepare(ctx context.Context, spec sandbox.ExecSpec) (*sandbox.PreparedCmd, error) {
	d.prepareCalls.Add(1)
	return d.inner.Prepare(ctx, spec)
}

func TestValidateCron(t *testing.T) {
	valid := []string{
		"* * * * *", "*/15 * * * *", "15 9 * * 1-5",
		"0,15,30,45 9,14 * * 1,3", "0 0 * * 7", "0 0 * * 5-7",
		"0-59/5 0-23 1-31 1-12 0-7", "15/5 * * * *",
		"@hourly", "@daily", "@weekly", "manual", "MANUAL",
	}
	for _, expr := range valid {
		if err := ValidateCron(expr); err != nil {
			t.Fatalf("ValidateCron(%q): %v", expr, err)
		}
	}

	invalid := []string{
		"",
		"* * *",
		"* * * * * *",
		"60 * * * *",
		"* 24 * * *",
		"* * 0 * *",
		"* * * 13 *",
		"* * * * 8",
		"*/0 * * * *",
		"*/-2 * * * *",
		"10-5 * * * *",
		"abc * * * *",
		"0, * * * *",
		"1-2-3 * * * *",
		"0--0 * * * *",
		"*/1/2 * * * *",
		"5-60 * * * *",
		"1- * * * *",
		"/2 * * * *",
	}
	for _, expr := range invalid {
		if err := ValidateCron(expr); err == nil {
			t.Fatalf("expected ValidateCron(%q) to return error", expr)
		}
	}
}

func TestSchedulerPrecheckPassAndZeroTokenSkip(t *testing.T) {
	solirHome := t.TempDir()
	workDir := t.TempDir()
	userHome := t.TempDir()
	layout, err := sandbox.NewLayout(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}

	spy := newSpySandboxDriver()
	fixedNow := time.Date(2026, time.June, 10, 12, 0, 0, 0, time.UTC)
	sched, err := NewScheduler(SchedulerConfig{
		SolirHome:              solirHome,
		Driver:                 spy,
		Layout:                 layout,
		UserHome:               userHome,
		MaxPrecheckOutputBytes: 24,
		Now:                    func() time.Time { return fixedNow },
	})
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}

	allowed, recPass := sched.EvaluateRunGate(context.Background(), PrecheckRequest{
		AutomationID:   "auto-pass",
		WorkDir:        workDir,
		PrecheckCmd:    "echo ready && true",
		MaxConcurrency: 1,
		Now:            fixedNow,
	})
	if !allowed {
		t.Fatalf("expected precheck pass to allow dispatch, got %+v", recPass)
	}
	if recPass.GetStatus() != StatusDispatched || recPass.GetPrecheckExitCode() != 0 {
		t.Fatalf("unexpected pass record: %+v", recPass)
	}
	if strings.TrimSpace(recPass.GetPrecheckOutput()) != "ready" {
		t.Fatalf("unexpected precheck output: %q", recPass.GetPrecheckOutput())
	}
	if sched.ListHistory("", 1).GetActiveRuns() != 1 || sched.AcquireSlot("auto-pass", 1) {
		t.Fatal("expected active slot held for dispatched run")
	}
	sched.ReleaseSlot("auto-pass")
	if sched.ListHistory("", 1).GetActiveRuns() != 0 {
		t.Fatalf("expected active runs 0 after ReleaseSlot, got %d", sched.ListHistory("", 1).GetActiveRuns())
	}

	allowedSkip, recSkip := sched.EvaluateRunGate(context.Background(), PrecheckRequest{
		AutomationID:   "auto-skip",
		WorkDir:        workDir,
		PrecheckCmd:    "printf '0123456789abcdefghijklmnopqrstuvwxyz' >&2; false",
		MaxConcurrency: 1,
		Now:            fixedNow.Add(time.Minute),
	})
	if allowedSkip {
		t.Fatalf("expected exit-1 precheck to skip dispatch, got %+v", recSkip)
	}
	if recSkip.GetStatus() != StatusSkippedPrecheck || recSkip.GetPrecheckExitCode() != 1 {
		t.Fatalf("unexpected skipped record: %+v", recSkip)
	}
	if len(recSkip.GetPrecheckOutput()) != 24 || recSkip.GetPrecheckOutput() != "0123456789abcdefghijklmn" {
		t.Fatalf("expected bounded precheck output of 24 bytes, got %q", recSkip.GetPrecheckOutput())
	}
	if sched.ListHistory("", 1).GetActiveRuns() != 0 {
		t.Fatalf("expected slot released on skipped_precheck, got active=%d", sched.ListHistory("", 1).GetActiveRuns())
	}
	if spy.prepareCalls.Load() != 2 {
		t.Fatalf("expected 2 sandbox precheck calls, got %d", spy.prepareCalls.Load())
	}

	allowedTimeout, recTimeout := sched.EvaluateRunGate(context.Background(), PrecheckRequest{
		AutomationID:   "auto-timeout",
		WorkDir:        workDir,
		PrecheckCmd:    "sleep 5",
		MaxConcurrency: 1,
		Now:            fixedNow.Add(2 * time.Minute),
		Timeout:        150 * time.Millisecond,
	})
	if allowedTimeout {
		t.Fatalf("expected timed-out precheck to skip dispatch, got %+v", recTimeout)
	}
	if recTimeout.GetStatus() != StatusSkippedPrecheck || recTimeout.GetPrecheckExitCode() != -1 || recTimeout.GetPrecheckOutput() != "precheck timed out" {
		t.Fatalf("unexpected precheck timeout record: %+v", recTimeout)
	}
	if sched.ListHistory("", 1).GetActiveRuns() != 0 {
		t.Fatalf("expected slot released on precheck timeout, got %d", sched.ListHistory("", 1).GetActiveRuns())
	}
}

func TestSchedulerConcurrencyCap(t *testing.T) {
	spy := newSpySandboxDriver()
	fixedNow := time.Date(2026, time.June, 10, 12, 0, 0, 0, time.UTC)
	sched, err := NewScheduler(SchedulerConfig{
		Driver:               spy,
		MaxGlobalConcurrency: 2,
		Now:                  func() time.Time { return fixedNow },
	})
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}

	if !sched.AcquireSlot("auto-1", 1) {
		t.Fatal("expected first AcquireSlot for auto-1 to succeed")
	}
	if sched.AcquireSlot("auto-1", 1) {
		t.Fatal("expected second AcquireSlot for auto-1 to hit per-automation cap=1")
	}

	allowed, rec := sched.EvaluateRunGate(context.Background(), PrecheckRequest{
		AutomationID:   "auto-1",
		PrecheckCmd:    "echo should-not-run",
		MaxConcurrency: 1,
		Now:            fixedNow,
	})
	if allowed || rec.GetStatus() != StatusDeferredConcurrency {
		t.Fatalf("expected deferred_concurrency, got allowed=%v rec=%+v", allowed, rec)
	}
	if spy.prepareCalls.Load() != 0 {
		t.Fatalf("expected zero precheck executions when deferred by concurrency, got %d", spy.prepareCalls.Load())
	}

	if !sched.AcquireSlot("auto-2", 1) {
		t.Fatal("expected AcquireSlot for auto-2 to succeed under global cap=2")
	}
	allowedGlobal, recGlobal := sched.EvaluateRunGate(context.Background(), PrecheckRequest{
		AutomationID:   "auto-3",
		MaxConcurrency: 1,
		Now:            fixedNow,
	})
	if allowedGlobal || recGlobal.GetStatus() != StatusDeferredConcurrency {
		t.Fatalf("expected global cap deferred_concurrency, got allowed=%v rec=%+v", allowedGlobal, recGlobal)
	}

	sched.ReleaseSlot("auto-1")
	allowedAfter, recAfter := sched.EvaluateRunGate(context.Background(), PrecheckRequest{
		AutomationID:   "auto-3",
		MaxConcurrency: 1,
		Now:            fixedNow,
	})
	if !allowedAfter || recAfter.GetStatus() != StatusDispatched {
		t.Fatalf("expected auto-3 to dispatch after ReleaseSlot, got allowed=%v rec=%+v", allowedAfter, recAfter)
	}
	sched.ReleaseSlot("auto-2")
	sched.ReleaseSlot("auto-3")
	if sched.ListHistory("", 1).GetActiveRuns() != 0 {
		t.Fatalf("expected 0 active runs, got %d", sched.ListHistory("", 1).GetActiveRuns())
	}
}

func TestWakeWindowReportedWithoutBlockingManualRuns(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		sched, err := NewScheduler(SchedulerConfig{DefaultWakeSettleSec: 30})
		if err != nil {
			t.Fatal(err)
		}
		sched.NotifyWake()
		want := time.Now().Add(30 * time.Second).UnixMilli()
		if got := sched.ListHistory("", 1).GetWakeSettleUntilUnixMs(); got != want {
			t.Fatalf("wake settle deadline = %d, want %d", got, want)
		}
		allowed, rec := sched.EvaluateRunGate(t.Context(), PrecheckRequest{AutomationID: "manual"})
		if !allowed || rec.GetStatus() != StatusDispatched || rec.GetTriggerKind() != "manual" {
			t.Fatalf("manual run blocked after wake: %v", rec)
		}
		sched.ReleaseSlot("manual")
		time.Sleep(30 * time.Second)
		if got := sched.ListHistory("", 1).GetWakeSettleUntilUnixMs(); got != 0 {
			t.Fatalf("expired wake deadline still reported: %d", got)
		}
	})
}

func TestSchedulerPersistedHistoryRoundTripAndBound(t *testing.T) {
	solirHome := t.TempDir()
	sched, err := NewScheduler(SchedulerConfig{
		SolirHome: solirHome,
	})
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}

	base := time.Date(2026, time.June, 10, 0, 0, 0, 0, time.UTC)
	for i := 1; i <= 215; i++ {
		autoID := "auto-even"
		if i%2 == 1 {
			autoID = "auto-odd"
		}
		sched.RecordRun(&clefpb.AutomationRunRecord{
			RunId:            fmt.Sprintf("run-%03d", i),
			AutomationId:     autoID,
			TriggerKind:      "cron",
			Status:           StatusDispatched,
			PrecheckExitCode: 0,
			StartedAt:        base.Add(time.Duration(i) * time.Minute).UTC().Format(time.RFC3339),
		})
	}

	sched.RecordRun(&clefpb.AutomationRunRecord{
		RunId:            "run-215",
		AutomationId:     "auto-odd",
		SessionId:        "sess-215",
		TriggerKind:      "cron",
		Status:           StatusDispatched,
		PrecheckExitCode: 0,
		StartedAt:        base.Add(215 * time.Minute).UTC().Format(time.RFC3339),
		FinishedAt:       base.Add(216 * time.Minute).UTC().Format(time.RFC3339),
	})

	historyFile := filepath.Join(solirHome, "meta", "automation_runs.json")
	info, err := os.Stat(historyFile)
	if err != nil {
		t.Fatalf("stat automation_runs.json: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Fatalf("automation_runs.json perm = %o, want 0600", perm)
	}

	reopened, err := NewScheduler(SchedulerConfig{
		SolirHome: solirHome,
	})
	if err != nil {
		t.Fatalf("reopen NewScheduler: %v", err)
	}

	all := reopened.ListHistory("", 0)
	if len(all.GetRuns()) != DefaultMaxHistory {
		t.Fatalf("expected bounded history of %d records, got %d", DefaultMaxHistory, len(all.GetRuns()))
	}
	if all.GetRuns()[0].GetRunId() != "run-215" || all.GetRuns()[0].GetSessionId() != "sess-215" {
		t.Fatalf("expected newest updated record run-215 first, got %+v", all.GetRuns()[0])
	}
	if all.GetRuns()[len(all.GetRuns())-1].GetRunId() != "run-016" {
		t.Fatalf("expected oldest retained record run-016, got %q", all.GetRuns()[len(all.GetRuns())-1].GetRunId())
	}

	filtered := reopened.ListHistory("auto-even", 3)
	if len(filtered.GetRuns()) != 3 {
		t.Fatalf("expected limit=3 filtered runs, got %d", len(filtered.GetRuns()))
	}
	for _, r := range filtered.GetRuns() {
		if r.GetAutomationId() != "auto-even" {
			t.Fatalf("unexpected automation_id %q in filtered history", r.GetAutomationId())
		}
	}
}
