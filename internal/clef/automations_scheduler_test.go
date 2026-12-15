package clef

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/automations"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func TestUpsertAutomationScheduleValidation(t *testing.T) {
	gw, _, _ := newStageCGateway(t)

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_AUTOMATIONS_UPSERT, &clefpb.Automation{
		Name:        "Bad Cron",
		Prompt:      "check",
		TriggerKind: "cron",
		Schedule:    "99 * * * *",
		Enabled:     true,
	}); err == nil {
		t.Fatalf("expected invalid cron schedule to be rejected")
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_AUTOMATIONS_UPSERT, &clefpb.Automation{
		Name:        "Bad OneShot",
		Prompt:      "check",
		TriggerKind: "one_shot",
		Schedule:    "not-rfc3339",
		Enabled:     true,
	}); err == nil {
		t.Fatalf("expected invalid one_shot schedule to be rejected")
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_AUTOMATIONS_UPSERT, &clefpb.Automation{
		Name:        "Valid OneShot",
		Prompt:      "check",
		TriggerKind: "one_shot",
		Schedule:    "2026-06-15T10:00:00Z",
		Enabled:     true,
	}); err != nil {
		t.Fatalf("expected valid RFC3339 one_shot schedule to succeed: %v", err)
	}
}

func TestBackgroundSchedulersCronOneShotWakeAndArchive(t *testing.T) {
	gw, _, _ := newStageCGateway(t)

	var cronRuns atomic.Int32
	var oneShotRuns atomic.Int32
	var mu sync.Mutex
	var prompts []string
	gw.toolExecHook = func(_ context.Context, _, _, _, prompt string, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		mu.Lock()
		prompts = append(prompts, prompt)
		mu.Unlock()
		switch prompt {
		case "cron-job":
			cronRuns.Add(1)
		case "oneshot-job":
			oneShotRuns.Add(1)
		case "failing-job":
			return parsedCLIOutput{}, errors.New("boom")
		}
		return parsedCLIOutput{Text: "ok"}, nil
	}

	if _, _, err := gw.cfg.Sessions.Append(sessionlog.AppendInput{
		SessionID: "sess-cold-1",
		Title:     "Cold Archive Candidate",
		CLI:       "claude",
		Type:      "chat.prompt",
		Payload:   map[string]string{"role": "user", "content": "old session body"},
	}); err != nil {
		t.Fatalf("seed cold session: %v", err)
	}

	synctest.Test(t, func(t *testing.T) {
		defer func() {
			gw.baseCancel()
			gw.cfg.Loop.Close()
			gw.asyncWG.Wait()
		}()
		baseNow := time.Now().UTC()

		if _, err := gw.upsertAutomationInternal(&clefpb.Automation{
			Id:             "auto-cron-1",
			Name:           "Every Minute",
			Prompt:         "cron-job",
			ToolId:         "claude",
			TriggerKind:    "cron",
			Schedule:       "* * * * *",
			MaxConcurrency: 1,
			WakeSettleSec:  90,
			Enabled:        true,
		}); err != nil {
			t.Fatalf("upsert cron: %v", err)
		}
		if _, err := gw.upsertAutomationInternal(&clefpb.Automation{
			Id:             "auto-oneshot-1",
			Name:           "One Shot Future",
			Prompt:         "oneshot-job",
			ToolId:         "claude",
			TriggerKind:    "one_shot",
			Schedule:       baseNow.Add(45 * time.Second).Format(time.RFC3339),
			MaxConcurrency: 1,
			Enabled:        true,
		}); err != nil {
			t.Fatalf("upsert one_shot: %v", err)
		}

		gw.StartBackgroundSchedulers()
		synctest.Wait()

		if got := cronRuns.Load(); got != 1 {
			t.Fatalf("expected cron automation to fire once at t=0, got %d", got)
		}
		if got := oneShotRuns.Load(); got != 0 {
			t.Fatalf("expected one_shot not to fire before due time, got %d", got)
		}

		time.Sleep(30 * time.Second)
		synctest.Wait()
		if got := cronRuns.Load(); got != 1 {
			t.Fatalf("expected cron deduplicated within same minute (t+30s), got %d", got)
		}

		time.Sleep(30 * time.Second)
		synctest.Wait()
		if got := cronRuns.Load(); got != 2 {
			t.Fatalf("expected cron to fire again in next minute (t+60s), got %d", got)
		}
		if got := oneShotRuns.Load(); got != 1 {
			t.Fatalf("expected one_shot to fire once after due time, got %d", got)
		}

		hist := gw.AutomationScheduler().ListHistory("auto-cron-1", 10)
		if len(hist.GetRuns()) < 2 {
			t.Fatalf("expected >=2 recorded cron runs, got %+v", hist.GetRuns())
		}
		latest := hist.GetRuns()[0]
		if latest.GetSessionId() == "" || latest.GetFinishedAt() == "" || latest.GetStatus() != "completed" {
			t.Fatalf("expected completed run with sessionId and finishedAt, got %+v", latest)
		}
		if gw.AutomationScheduler().ActiveRuns() != 0 {
			t.Fatalf("expected slot released after completion, got %d", gw.AutomationScheduler().ActiveRuns())
		}

		gw.NotifySystemWake()
		time.Sleep(60 * time.Second)
		synctest.Wait()
		if got := cronRuns.Load(); got != 2 {
			t.Fatalf("expected wake settle (90s) to defer cron at t+120s, got %d", got)
		}
		wakeHist := gw.AutomationScheduler().ListHistory("auto-cron-1", 1)
		if len(wakeHist.GetRuns()) == 0 || wakeHist.GetRuns()[0].GetStatus() != automations.StatusDeferredWakeSettle {
			t.Fatalf("expected deferred_wake_settle record, got %+v", wakeHist.GetRuns())
		}

		time.Sleep(60 * time.Second)
		synctest.Wait()
		if got := cronRuns.Load(); got != 3 {
			t.Fatalf("expected cron to resume after wake settle expired at t+180s, got %d", got)
		}
		if got := oneShotRuns.Load(); got != 1 {
			t.Fatalf("expected one_shot never to re-fire, got %d", got)
		}
	})

	if _, err := os.Stat(filepath.Join(gw.cfg.SolirHome, "sessions", "sess-cold-1")); err != nil {
		t.Fatalf("expected cold session dir present: %v", err)
	}
}

func TestBackgroundSchedulerArchivesColdSessionsAfter24Hours(t *testing.T) {
	gw, _, _ := newStageCGateway(t)
	if _, _, err := gw.cfg.Sessions.Append(sessionlog.AppendInput{
		SessionID: "sess-ancient",
		Title:     "Ancient Session",
		CLI:       "claude",
		Type:      "chat.prompt",
		Payload:   map[string]string{"role": "user", "content": "ancient prompt"},
	}); err != nil {
		t.Fatalf("seed ancient session: %v", err)
	}
	summaryPath := filepath.Join(gw.cfg.SolirHome, "sessions", "sess-ancient", "summary.json")
	raw, err := os.ReadFile(summaryPath)
	if err != nil {
		t.Fatalf("read summary: %v", err)
	}
	oldStamp := time.Date(1999, time.January, 1, 0, 0, 0, 0, time.UTC)
	var sum sessionlog.SessionSummary
	if err := json.Unmarshal(raw, &sum); err != nil {
		t.Fatalf("unmarshal summary: %v", err)
	}
	sum.UpdatedAt = oldStamp
	patched, err := json.Marshal(sum)
	if err != nil {
		t.Fatalf("marshal summary: %v", err)
	}
	if err := os.WriteFile(summaryPath, patched, 0o600); err != nil {
		t.Fatalf("write old summary: %v", err)
	}
	if err := gw.cfg.Sessions.Close(); err != nil {
		t.Fatalf("close sessionlog: %v", err)
	}
	reloaded, err := sessionlog.Open(gw.cfg.SolirHome)
	if err != nil {
		t.Fatalf("reopen sessionlog: %v", err)
	}
	gw.cfg.Sessions = reloaded

	synctest.Test(t, func(t *testing.T) {
		defer func() {
			gw.baseCancel()
			gw.cfg.Loop.Close()
			gw.asyncWG.Wait()
		}()
		gw.schedTickInterval = time.Hour
		gw.StartBackgroundSchedulers()
		synctest.Wait()
	})

	zstPath := filepath.Join(gw.cfg.SolirHome, "archive", "sess-ancient", "events.0001.jsonl.zst")
	if _, err := os.Stat(zstPath); err != nil {
		t.Fatalf("expected cold session archived to %s: %v", zstPath, err)
	}
}

func TestAutomationFailedRunRecordsStatusAndReleasesSlot(t *testing.T) {
	gw, _, _ := newStageCGateway(t)
	doneCh := make(chan struct{}, 1)
	gw.toolExecHook = func(_ context.Context, _, _, _, _ string, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		defer func() {
			select {
			case doneCh <- struct{}{}:
			default:
			}
		}()
		return parsedCLIOutput{}, errors.New("simulated failure")
	}

	if _, err := gw.upsertAutomationInternal(&clefpb.Automation{
		Id:          "auto-fail-1",
		Name:        "Failing Auto",
		Prompt:      "fail now",
		ToolId:      "claude",
		TriggerKind: "manual",
		Schedule:    "manual",
		Enabled:     true,
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := gw.runAutomationInternal(context.Background(), "auto-fail-1"); err != nil {
		t.Fatalf("runAutomationInternal: %v", err)
	}
	select {
	case <-doneCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for failing automation turn")
	}
	gw.baseCancel()
	gw.cfg.Loop.Close()
	gw.asyncWG.Wait()

	hist := gw.AutomationScheduler().ListHistory("auto-fail-1", 5)
	if len(hist.GetRuns()) != 1 {
		t.Fatalf("expected 1 run record, got %+v", hist.GetRuns())
	}
	rec := hist.GetRuns()[0]
	if rec.GetStatus() != automations.StatusFailed || rec.GetFinishedAt() == "" || rec.GetSessionId() == "" {
		t.Fatalf("expected failed status with finishedAt and sessionId, got %+v", rec)
	}
	if gw.AutomationScheduler().ActiveRuns() != 0 {
		t.Fatalf("expected slot released after failure, got %d", gw.AutomationScheduler().ActiveRuns())
	}
}
