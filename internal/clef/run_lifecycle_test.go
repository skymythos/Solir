package clef

import (
	"context"
	"strings"
	"testing"
	"unicode/utf8"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func relayThread(t *testing.T) (*Gateway, string) {
	t.Helper()
	g, _ := newWave2BGateway(t, nil)
	sess, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: "claude", Title: "Review scrolling"})
	if err != nil {
		t.Fatal(err)
	}
	return g, sess.Id
}

func TestTurnDirectoryRequiresLiveSession(t *testing.T) {
	g, sid := relayThread(t)
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	in := &clefpb.SendPromptRequest{SessionId: sid, WorkspaceMode: "discuss"}
	if dir, readOnly, err := g.turnDirectory(layout, in); err != nil || dir == "" || !readOnly {
		t.Fatal("expected private discussion directory", dir, readOnly, err)
	}
	editFixtureSession(t, g, sid, func(s *clefpb.Session) { s.Archived = true })
	for _, id := range []string{sid, "missing"} {
		in.SessionId = id
		if dir, _, err := g.turnDirectory(layout, in); err == nil || dir != "" {
			t.Fatal("inactive session received a working directory", dir, err)
		}
	}
}

func TestHistoryBudgetKeepsNewestEntries(t *testing.T) {
	if len(trimHistoryEntriesToBudget(nil)) != 0 {
		t.Fatal("empty history added context")
	}
	entries := make([]string, maxSessionHistoryMessages+1)
	entries[0], entries[1] = "oldest", "second"
	if got := trimHistoryEntriesToBudget(entries); len(got) != maxSessionHistoryMessages || got[0] != "second" {
		t.Fatal("message limit retained the wrong range")
	}
	last := strings.Repeat("a", maxSessionHistoryTotalChars)
	if got := trimHistoryEntriesToBudget([]string{"prior", last}); len(got) != 1 || got[0] != last {
		t.Fatal("character limit discarded the newest entry")
	}
}

func TestRunRelayReviewBoundToSourceAndDestination(t *testing.T) {
	g, sid := relayThread(t)
	g.toolExecHook = func(_ context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: in.ToolId + " outcome"}, nil
	}
	first := &clefpb.SendPromptRequest{SessionId: sid, ToolId: "claude", WorkspaceMode: "discuss", Prompt: "private omitted detail"}
	receipt, err := g.sendSessionPrompt(t.Context(), nil, first, "one")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	next := &clefpb.SendPromptRequest{SessionId: sid, ToolId: "codex", WorkspaceMode: "discuss", Prompt: "review", HandoffConfirmed: true, HandoffContext: "reviewed goal"}
	bindTestPreview(t, g, next)
	other := proto.CloneOf(next)
	other.ToolId = "agy"
	if err := g.checkHandoffRevision(t.Context(), requireSessionSnapshot(t, g, sid), other); err == nil || classifyHandlerError(clefpb.ClefOp_CLEF_OP_SESSION_SEND, err).I18NKey != "err.handoff_changed" {
		t.Fatal("changed destination accepted")
	}
	first.Prompt = "second instruction"
	if _, err := g.sendSessionPrompt(t.Context(), nil, first, "one"); err == nil {
		t.Fatal("same key accepted different content")
	}
	if _, err := g.sendSessionPrompt(t.Context(), nil, first, "two"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if _, err := g.sendSessionPrompt(t.Context(), nil, next, "three"); err == nil {
		t.Fatal("changed history accepted")
	}
	bindTestPreview(t, g, next)
	if _, err := g.sendSessionPrompt(t.Context(), nil, next, "three"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	restored := g.buildRecentSessionHistoryContext(sid, "next", "codex")
	if strings.Contains(restored, "private omitted detail") || !strings.Contains(restored, "reviewed goal") {
		t.Fatal("rebuilt history escaped its confirmed scope")
	}
	old, err := g.promptLookup(&clefpb.SendPromptRequest{SessionId: sid, ToolId: "claude", WorkspaceMode: "discuss", Prompt: "private omitted detail"}, "one")
	if err != nil || old.GetRunId() != receipt.RunId || old.GetRun().GetStatus() != "superseded" {
		t.Fatalf("lost original receipt: %v", err)
	}
	ev, ok := g.cfg.Sessions.RecordedEvent(sid, "one")
	current, err := g.receiptFor(ev)
	if !ok || err != nil || current.GetRun().GetStatus() != "superseded" {
		t.Fatal("obsolete receipt was projected as active")
	}
}

func TestChangedReceiverRequiresReviewEvenOnSameTool(t *testing.T) {
	g, sid := relayThread(t)
	req := &clefpb.SendPromptRequest{SessionId: sid, ToolId: "claude", Prompt: "continue"}
	fact := g.acceptedFact("previous", req)
	fact.Receiver = "old-account"
	if _, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{SessionID: sid, Type: "chat.prompt", Run: fact}); err != nil {
		t.Fatal(err)
	}
	if err := g.appendPhase(sid, "previous", "failed"); err != nil {
		t.Fatal(err)
	}
	err := g.checkHandoffRevision(t.Context(), requireSessionSnapshot(t, g, sid), req)
	if err == nil || classifyHandlerError(clefpb.ClefOp_CLEF_OP_SESSION_SEND, err).Reason != "HANDOFF_REQUIRED" {
		t.Fatalf("account change did not request review: %v", err)
	}
	req.HandoffConfirmed = true
	if g.validateHandoff(req) == nil {
		t.Fatal("empty handoff could expose the previous account history")
	}
}

func TestRunRelayStaleStopCannotCancelNextRun(t *testing.T) {
	g, sid := relayThread(t)
	entered := make(chan struct{})
	g.toolExecHook = func(ctx context.Context, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		close(entered)
		<-ctx.Done()
		return parsedCLIOutput{}, ctx.Err()
	}
	req := &clefpb.SendPromptRequest{SessionId: sid, ToolId: "claude", Prompt: "review", WorkspaceMode: "discuss"}
	result, err := g.sendSessionPrompt(t.Context(), nil, req, "held")
	if err != nil {
		t.Fatal(err)
	}
	<-entered
	if _, err := g.stopLocalRun(&clefpb.StopSessionRequest{SessionId: sid, ExpectedRunId: "older"}); err == nil {
		t.Fatal("accepted old stop")
	}
	recovered, err := g.promptLookup(req, "held")
	if err != nil || result.RunId != recovered.GetRunId() || g.runSnapshot(sid).GetStatus() != "running" {
		t.Fatal("active run was lost")
	}
	if _, err := g.stopLocalRun(&clefpb.StopSessionRequest{SessionId: sid, ExpectedRunId: result.RunId}); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if g.runSnapshot(sid).GetStatus() != "stopped" || g.turnInProgress(sid) {
		t.Fatal("stop was not terminal")
	}
}

func TestRunRelayApprovalDoesNotSurviveRestart(t *testing.T) {
	g, sid := relayThread(t)
	editFixtureSession(t, g, sid, func(session *clefpb.Session) {
		session.PendingApproval = true
	})
	st := g.snapshotPersistPayload()
	if !requireSessionSnapshot(t, g, sid).GetPendingApproval() {
		t.Fatal("snapshot changed live approval")
	}
	for _, sess := range st.Sessions {
		if sess.GetPendingApproval() {
			t.Fatal("saved a process-local approval")
		}
		sess.PendingApproval = true
	}
	if err := g.applyLoadedGatewayState(&st); err != nil {
		t.Fatal(err)
	}
	if requireSessionSnapshot(t, g, sid).GetPendingApproval() {
		t.Fatal("restored a badge without a pending request")
	}
}

func TestRunRelayRestartNeverRedispatchesUnknown(t *testing.T) {
	g, sid := relayThread(t)
	req := &clefpb.SendPromptRequest{SessionId: sid, ToolId: "claude", Prompt: "review"}
	_, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{SessionID: sid, Type: "chat.prompt", BlockID: "blk-u-old", Run: g.acceptedFact("old", req), IdempotencyKey: "original"})
	if err != nil {
		t.Fatal(err)
	}
	if err := g.appendPhase(sid, "old", "running"); err != nil {
		t.Fatal(err)
	}
	g.restoreLocalRuns()
	if err := g.finishLocalRun(req, "old", nil, nil, 0); err != nil {
		t.Fatal(err)
	}
	if g.runSnapshot(sid).GetStatus() != "unknown" {
		t.Fatal("lost uncertain run")
	}
	if _, err := g.sendSessionPrompt(t.Context(), nil, req, "duplicate"); err == nil {
		t.Fatal("allowed a second dispatch")
	}
	if _, err := g.stopLocalRun(&clefpb.StopSessionRequest{SessionId: sid, ExpectedRunId: "old", ReconcileInterrupted: true}); err != nil {
		t.Fatal(err)
	}
	if g.runSnapshot(sid).GetStatus() != "stopped" {
		t.Fatal("did not reconcile")
	}
}

func TestLongRelayRetainsRecentDecisionsWithoutDuplicatingReferences(t *testing.T) {
	const files = "\nChanged files (references only)\ninternal/clef/handoff.go"
	first := "Original goal\n" + strings.Repeat("x✓", 6500) + "\nVerified restart test"
	second := composeHandoff(first+files, "Codex confirmed the guard", files)
	third := composeHandoff(second, "Antigravity reviewed recovery", files)
	for _, fact := range []string{"Original goal", "Verified restart test", "Codex confirmed the guard", "Antigravity reviewed recovery", files, "Previously reviewed context"} {
		if strings.Count(third, fact) != 1 {
			t.Fatalf("missing or duplicated %q", fact)
		}
	}
	if !utf8.ValidString(third) || len(third) > handoffBudget {
		t.Fatal("invalid handoff budget")
	}
}
