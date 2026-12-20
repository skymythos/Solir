package clef

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/automations"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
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

func TestManualRunDuringWakePreservesSchedule(t *testing.T) {
	gw, _, _ := newStageCGateway(t)
	gw.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: "ok"}, nil
	}
	auto, err := gw.upsertAutomationInternal(&clefpb.Automation{
		Id:          "auto-once",
		Name:        "One shot",
		Prompt:      "check",
		TriggerKind: "one_shot",
		Schedule:    "2026-06-15T10:00:00Z",
		Enabled:     true,
	})
	if err != nil {
		t.Fatal(err)
	}
	gw.NotifySystemWake()
	if _, err := gw.runAutomationInternal(t.Context(), auto.GetId()); err != nil {
		t.Fatal(err)
	}
	gw.asyncWG.Wait()
	history := gw.autoScheduler.ListHistory(auto.GetId(), 0)
	if len(history.GetRuns()) != 1 || history.GetActiveRuns() != 0 {
		t.Fatalf("unexpected run history: %v", history)
	}
	rec := history.GetRuns()[0]
	if rec.GetTriggerKind() != "manual" || rec.GetStatus() != "completed" || rec.GetSessionId() == "" || rec.GetFinishedAt() == "" {
		t.Fatalf("unexpected manual run: %v", rec)
	}
	current := gw.automationSnapshot(auto.GetId())
	if !current.GetEnabled() || current.GetSchedule() != auto.GetSchedule() || current.GetLastRunAt() == "" {
		t.Fatalf("unexpected one-shot state: %v", current)
	}
}

func TestAutomationFailedRunRecordsStatusAndReleasesSlot(t *testing.T) {
	gw, _, _ := newStageCGateway(t)
	doneCh := make(chan struct{}, 1)
	gw.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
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

	hist := gw.autoScheduler.ListHistory("auto-fail-1", 5)
	if len(hist.GetRuns()) != 1 {
		t.Fatalf("expected 1 run record, got %+v", hist.GetRuns())
	}
	rec := hist.GetRuns()[0]
	if rec.GetStatus() != automations.StatusFailed || rec.GetFinishedAt() == "" || rec.GetSessionId() == "" {
		t.Fatalf("expected failed status with finishedAt and sessionId, got %+v", rec)
	}
	if gw.autoScheduler.ListHistory("", 1).GetActiveRuns() != 0 {
		t.Fatalf("expected slot released after failure, got %d", gw.autoScheduler.ListHistory("", 1).GetActiveRuns())
	}
}
