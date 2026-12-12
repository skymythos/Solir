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

func TestMatchesCron(t *testing.T) {
	sunMidnight := time.Date(2026, time.January, 4, 0, 0, 0, 0, time.UTC)
	monMorning := time.Date(2026, time.January, 5, 9, 15, 0, 0, time.UTC)
	wedAfternoon := time.Date(2026, time.January, 7, 14, 30, 0, 0, time.UTC)

	cases := []struct {
		expr string
		at   time.Time
		want bool
	}{
		{"* * * * *", monMorning, true},
		{"*/15 * * * *", monMorning, true},
		{"*/15 * * * *", time.Date(2026, time.January, 5, 9, 14, 0, 0, time.UTC), false},
		{"15 9 * * 1-5", monMorning, true},
		{"15 9 * * 1-5", sunMidnight, false},
		{"0,15,30,45 9,14 * * 1,3", monMorning, true},
		{"0,15,30,45 9,14 * * 1,3", wedAfternoon, true},
		{"0 0 * * 7", sunMidnight, true},
		{"0 0 * * 5-7", sunMidnight, true},
		{"@hourly", time.Date(2026, time.January, 5, 13, 0, 0, 0, time.UTC), true},
		{"@hourly", monMorning, false},
		{"@daily", sunMidnight, true},
		{"@daily", time.Date(2026, time.January, 5, 1, 0, 0, 0, time.UTC), false},
		{"@weekly", sunMidnight, true},
		{"@weekly", time.Date(2026, time.January, 5, 0, 0, 0, 0, time.UTC), false},
		{"manual", sunMidnight, false},
		{"MANUAL", monMorning, false},
	}

	for _, tc := range cases {
		got, err := MatchesCron(tc.expr, tc.at)
		if err != nil {
			t.Fatalf("MatchesCron(%q, %v) unexpected error: %v", tc.expr, tc.at, err)
		}
		if got != tc.want {
			t.Fatalf("MatchesCron(%q, %v) = %v, want %v", tc.expr, tc.at, got, tc.want)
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
	}
	for _, expr := range invalid {
		if _, err := MatchesCron(expr, monMorning); err == nil {
			t.Fatalf("expected MatchesCron(%q) to return error", expr)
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

	allowed, recPass := sched.EvaluateAndRecordPrecheck(context.Background(), PrecheckRequest{
		AutomationID:   "auto-pass",
		TriggerKind:    "cron",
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
	if sched.ActiveRuns() != 1 || sched.ActiveRunsFor("auto-pass") != 1 {
		t.Fatalf("expected active slot held for dispatched run, got total=%d auto=%d", sched.ActiveRuns(), sched.ActiveRunsFor("auto-pass"))
	}
	sched.ReleaseSlot("auto-pass")
	if sched.ActiveRuns() != 0 {
		t.Fatalf("expected active runs 0 after ReleaseSlot, got %d", sched.ActiveRuns())
	}

	allowedSkip, recSkip := sched.EvaluateAndRecordPrecheck(context.Background(), PrecheckRequest{
		AutomationID:   "auto-skip",
		TriggerKind:    "cron",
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
	if sched.ActiveRuns() != 0 {
		t.Fatalf("expected slot released on skipped_precheck, got active=%d", sched.ActiveRuns())
	}
	if spy.prepareCalls.Load() != 2 {
		t.Fatalf("expected 2 sandbox precheck calls, got %d", spy.prepareCalls.Load())
	}

	allowedTimeout, recTimeout := sched.EvaluateAndRecordPrecheck(context.Background(), PrecheckRequest{
		AutomationID:   "auto-timeout",
		TriggerKind:    "cron",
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
	if sched.ActiveRuns() != 0 {
		t.Fatalf("expected slot released on precheck timeout, got %d", sched.ActiveRuns())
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

	allowed, rec := sched.EvaluateAndRecordPrecheck(context.Background(), PrecheckRequest{
		AutomationID:   "auto-1",
		TriggerKind:    "cron",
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
	allowedGlobal, recGlobal := sched.EvaluateAndRecordPrecheck(context.Background(), PrecheckRequest{
		AutomationID:   "auto-3",
		TriggerKind:    "cron",
		MaxConcurrency: 1,
		Now:            fixedNow,
	})
	if allowedGlobal || recGlobal.GetStatus() != StatusDeferredConcurrency {
		t.Fatalf("expected global cap deferred_concurrency, got allowed=%v rec=%+v", allowedGlobal, recGlobal)
	}

	sched.ReleaseSlot("auto-1")
	allowedAfter, recAfter := sched.EvaluateAndRecordPrecheck(context.Background(), PrecheckRequest{
		AutomationID:   "auto-3",
		TriggerKind:    "cron",
		MaxConcurrency: 1,
		Now:            fixedNow,
	})
	if !allowedAfter || recAfter.GetStatus() != StatusDispatched {
		t.Fatalf("expected auto-3 to dispatch after ReleaseSlot, got allowed=%v rec=%+v", allowedAfter, recAfter)
	}
	sched.ReleaseSlot("auto-2")
	sched.ReleaseSlot("auto-3")
	if sched.ActiveRuns() != 0 {
		t.Fatalf("expected 0 active runs, got %d", sched.ActiveRuns())
	}
}

func TestSchedulerSleepWakeSettleGate(t *testing.T) {
	base := time.Date(2026, time.June, 10, 8, 0, 0, 0, time.UTC)
	curNow := base
	spy := newSpySandboxDriver()
	sched, err := NewScheduler(SchedulerConfig{
		Driver:               spy,
		DefaultWakeSettleSec: 60,
		ClockJumpThreshold:   90 * time.Second,
		Now:                  func() time.Time { return curNow },
	})
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}

	if sched.CheckClockJump(base, 60) {
		t.Fatal("first tick should not report clock jump")
	}
	curNow = base.Add(30 * time.Second)
	if sched.CheckClockJump(curNow, 60) {
		t.Fatal("normal 30s tick should not report clock jump")
	}

	wakeAt := base.Add(10 * time.Minute)
	curNow = wakeAt
	if !sched.CheckClockJump(wakeAt, 60) {
		t.Fatal("expected 9m30s wall-clock jump to trigger wake settle")
	}
	if !sched.WakeSettleUntil().Equal(wakeAt.Add(60 * time.Second)) {
		t.Fatalf("WakeSettleUntil = %v, want %v", sched.WakeSettleUntil(), wakeAt.Add(60*time.Second))
	}

	curNow = wakeAt.Add(20 * time.Second)
	allowedSched, recDefer := sched.EvaluateAndRecordPrecheck(context.Background(), PrecheckRequest{
		AutomationID: "auto-cron",
		TriggerKind:  "cron",
		PrecheckCmd:  "echo should-not-run",
		Now:          curNow,
	})
	if allowedSched || recDefer.GetStatus() != StatusDeferredWakeSettle {
		t.Fatalf("expected deferred_wake_settle during settle window, got allowed=%v rec=%+v", allowedSched, recDefer)
	}
	if spy.prepareCalls.Load() != 0 {
		t.Fatalf("expected zero precheck executions during wake settle, got %d", spy.prepareCalls.Load())
	}

	histDuring := sched.ListHistory("", 10)
	if histDuring.GetWakeSettleUntilUnixMs() != wakeAt.Add(60*time.Second).UnixMilli() {
		t.Fatalf("unexpected WakeSettleUntilUnixMs during settle: %d", histDuring.GetWakeSettleUntilUnixMs())
	}

	allowedManual, recManual := sched.EvaluateAndRecordPrecheck(context.Background(), PrecheckRequest{
		AutomationID: "auto-cron",
		ForceManual:  true,
		Now:          curNow,
	})
	if !allowedManual || recManual.GetStatus() != StatusDispatched || recManual.GetTriggerKind() != "manual" {
		t.Fatalf("expected ForceManual to bypass wake settle, got allowed=%v rec=%+v", allowedManual, recManual)
	}
	sched.ReleaseSlot("auto-cron")

	curNow = wakeAt.Add(90 * time.Second)
	allowedLongSettle, recLongDefer := sched.EvaluateAndRecordPrecheck(context.Background(), PrecheckRequest{
		AutomationID:  "auto-slow-settle",
		TriggerKind:   "cron",
		WakeSettleSec: 120,
		Now:           curNow,
	})
	if allowedLongSettle || recLongDefer.GetStatus() != StatusDeferredWakeSettle {
		t.Fatalf("expected per-automation 120s settle to defer at +90s, got allowed=%v rec=%+v", allowedLongSettle, recLongDefer)
	}

	allowedAfter, recAfter := sched.EvaluateAndRecordPrecheck(context.Background(), PrecheckRequest{
		AutomationID: "auto-cron",
		TriggerKind:  "cron",
		Now:          curNow,
	})
	if !allowedAfter || recAfter.GetStatus() != StatusDispatched {
		t.Fatalf("expected scheduled run allowed after 60s settle window, got allowed=%v rec=%+v", allowedAfter, recAfter)
	}
	sched.ReleaseSlot("auto-cron")

	histAfter := sched.ListHistory("", 10)
	if histAfter.GetWakeSettleUntilUnixMs() != 0 {
		t.Fatalf("expected WakeSettleUntilUnixMs=0 after settle expires, got %d", histAfter.GetWakeSettleUntilUnixMs())
	}
}

func TestSchedulerWakeSettleSynctestBubble(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		sched, err := NewScheduler(SchedulerConfig{
			DefaultWakeSettleSec: 30,
		})
		if err != nil {
			t.Fatalf("NewScheduler: %v", err)
		}
		sched.NotifyWake(time.Now(), 30)

		allowedBefore, recBefore := sched.EvaluateAndRecordPrecheck(context.Background(), PrecheckRequest{
			AutomationID: "auto-bubble",
			TriggerKind:  "cron",
		})
		if allowedBefore || recBefore.GetStatus() != StatusDeferredWakeSettle {
			t.Fatalf("expected deferred_wake_settle before sleep, got allowed=%v rec=%+v", allowedBefore, recBefore)
		}

		time.Sleep(31 * time.Second)
		allowedAfter, recAfter := sched.EvaluateAndRecordPrecheck(context.Background(), PrecheckRequest{
			AutomationID: "auto-bubble",
			TriggerKind:  "cron",
		})
		if !allowedAfter || recAfter.GetStatus() != StatusDispatched {
			t.Fatalf("expected dispatch after settle elapsed, got allowed=%v rec=%+v", allowedAfter, recAfter)
		}
		sched.ReleaseSlot("auto-bubble")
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
