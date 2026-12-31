package clef

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	ghplugin "github.com/SkyMythos-ai/skybot/internal/plugins/github"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

type coordinationRestart struct {
	g                           *Gateway
	home, user, project, parent string
}

func restartFixture(t *testing.T) *coordinationRestart {
	t.Helper()
	tmp := t.TempDir()
	f := &coordinationRestart{home: filepath.Join(tmp, "solir"), user: filepath.Join(tmp, "user")}
	repo := filepath.Join(f.user, "repo")
	initGatewayGitRepo(t, repo)
	f.g = openTestProjectGateway(t, f.home, f.user)
	t.Cleanup(func() {
		if err := f.g.Close(); err != nil {
			t.Error(err)
		}
	})
	pipe, closePipe := connectWaveTestPipe(t, f.g)
	defer closePipe()
	var project clefpb.Project
	callGatewayTestRPC(t, pipe, "recovery", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Name: "Recovery", Dir: repo, CoordinatorTool: "claude"}, &project)
	f.project, f.parent = project.Id, project.MainSessionId
	return f
}

func (f *coordinationRestart) restart(t *testing.T) *Gateway {
	t.Helper()
	if err := f.g.Close(); err != nil {
		t.Fatal(err)
	}
	f.g = openTestProjectGateway(t, f.home, f.user)
	return f.g
}

func (f *coordinationRestart) child(t *testing.T, name, status string) orchestration.Summary {
	t.Helper()
	child, err := f.g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{Title: name, ToolId: "claude", ProjectId: f.project, ParentSessionId: f.parent})
	if err != nil {
		t.Fatal(err)
	}
	registerFixtureSlot(t, f.g, f.project, f.parent, child.Id, "batch", orchestration.WakePolicyEachDone)
	run := "run-" + child.Id
	fixtureExecution(t, f.g, child, run, "read", status)
	return orchestration.Summary{ThreadID: child.Id, RunID: run, Status: status, Title: name, CLI: child.ToolId}
}

func coordinationDisk(t *testing.T, g *Gateway) persistedGatewayState {
	t.Helper()
	raw, err := os.ReadFile(g.stateMetaPath())
	if err != nil {
		t.Fatal(err)
	}
	var disk persistedGatewayState
	if err := json.Unmarshal(raw, &disk); err != nil {
		t.Fatal(err)
	}
	return disk
}

func noticeCopies(t *testing.T, g *Gateway, parent, id string) int {
	t.Helper()
	events, err := g.cfg.Sessions.Replay(parent, 0)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, event := range events {
		if event.BlockID == "blk-notice-"+id {
			n++
		}
	}
	return n
}

func resolveFixtureInspection(t *testing.T, g *Gateway, project, id string, confirmed bool) error {
	t.Helper()
	_, err := invokePeerOp(t, g, PeerContext{Transport: "unix-socket"}, clefpb.ClefOp_CLEF_OP_COORDINATION_RESOLVE, &clefpb.CoordinationResolveRequest{ProjectId: project, InspectionId: id, ConfirmedStopped: confirmed})
	return err
}

func TestCoordinationCompletionAndWakeHaveOneCommit(t *testing.T) {
	f := restartFixture(t)
	g := f.g
	result := f.child(t, "Read", sessionlog.RunDone)
	g.baseCancel()
	restore := blockCoordinationSave(t, g)
	err := g.completeAsyncThreadInWave(f.project, f.parent, "batch", result, g.fixtureDelivery(f.parent, result))
	restore()
	if err == nil {
		t.Fatal("missing storage error")
	}
	disk := coordinationDisk(t, g)
	snap := g.coordinationSnapshot()
	if len(disk.CoordinationWaves) != 1 || len(disk.PendingWakeups) != 0 || snap.ActiveCount(f.project) != 1 || len(snap.Pending) != 0 {
		t.Fatal("completion was visible without a durable successor")
	}
	assertDelivery := func(status, restartStatus clefpb.SubagentStatus) {
		t.Helper()
		restored := orchestration.New()
		restored.ImportSubagents(disk.Subagents)
		if len(disk.Subagents[f.parent]) != 1 || disk.Subagents[f.parent][0].Status != status {
			t.Fatal("activity was not in the same disk snapshot")
		}
		if g.orch.Proposal(result.ThreadID).GetStatus() != status || restored.Proposal(result.ThreadID).GetStatus() != restartStatus {
			t.Fatal("completion and activity diverged")
		}
	}
	assertDelivery(clefpb.SubagentStatus_SUBAGENT_STATUS_RUNNING, clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED)
	completeFixtureSlot(t, g, f.project, f.parent, "batch", result)
	completeFixtureSlot(t, g, f.project, f.parent, "batch", result)
	disk = coordinationDisk(t, g)
	assertDelivery(clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED, clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED)
	if len(disk.CoordinationWaves) != 0 || len(disk.PendingWakeups) != 1 || disk.PendingWakeups[0].Stage != orchestration.WakeQueued {
		t.Fatalf("completion did not commit a single follow-up: %v", disk.PendingWakeups)
	}
	key := disk.PendingWakeups[0].ID
	restore = blockCoordinationSave(t, g)
	_, err = g.claimWake(f.parent, key)
	restore()
	snapshot := g.coordinationSnapshot()
	queued := snapshot.Wake(f.parent, key)
	if err == nil || queued == nil || queued.Stage != orchestration.WakeQueued || len(snapshot.Pending[f.parent]) != 1 {
		t.Fatalf("failed claim did not preserve the queued wakeup: %v %v", queued, err)
	}
	var wg sync.WaitGroup
	claims := make(chan orchestration.Wake, 2)
	for range 2 {
		wg.Go(func() {
			w, err := g.claimWake(f.parent, key)
			if err != nil {
				t.Error(err)
			}
			if w.ID != "" {
				claims <- w
			}
		})
	}
	wg.Wait()
	if len(claims) != 1 {
		t.Fatalf("single receipt had %d owners", len(claims))
	}
	claim := <-claims
	if claim.RunID == "" || claim.Stage != orchestration.WakeClaimed || claim.RunID != coordinationDisk(t, g).PendingWakeups[0].RunID {
		t.Fatal(claim)
	}
	g = f.restart(t)
	settings := settingsFixture(t, g, f.project, nil)
	if len(settings.Inspections) != 1 || settings.Inspections[0].Id != key || settings.Inspections[0].StopRequired || settings.Active != 0 {
		t.Fatal(settings)
	}
	if g.runSnapshot(f.parent) != nil || g.runSnapshot(result.ThreadID).GetRunId() != result.RunID {
		t.Fatal("a missing dispatch receipt caused a resend")
	}
	if err := resolveFixtureInspection(t, g, f.project, key, false); err != nil {
		t.Fatal(err)
	}
	if got := settingsFixture(t, f.restart(t), f.project, nil); len(got.Inspections) != 0 {
		t.Fatal(got)
	}
}

func TestCoordinationRecoverySeparatesReportAndExecutionReceipts(t *testing.T) {
	f := restartFixture(t)
	g := f.g
	a := f.child(t, "One", sessionlog.RunDone)
	b := f.child(t, "Two", sessionlog.RunDone)
	g.baseCancel()
	completeFixtureSlot(t, g, f.project, f.parent, "batch", a)
	completeFixtureSlot(t, g, f.project, f.parent, "batch", b)
	queue := g.coordinationSnapshot().Pending[f.parent]
	if len(queue) != 2 || queue[0].ID == queue[1].ID || queue[0].RunID == queue[1].RunID {
		t.Fatalf("results shared an identity: %v", queue)
	}
	first, err := g.claimWake(f.parent, queue[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	second, err := g.claimWake(f.parent, queue[1].ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range []orchestration.Wake{first, second} {
		if err := g.ensureThreadReports(item); err != nil {
			t.Fatal(err)
		}
	}
	restore := blockCoordinationSave(t, g)
	err = g.reportAndSettle(first, "First conclusion", false)
	restore()
	if err == nil || !g.hasReportReceipt(first) || len(g.coordinationSnapshot().Pending[f.parent]) != 2 {
		t.Fatal("failed settlement lost its receipt")
	}
	fixtureExecution(t, g, requireSessionSnapshot(t, g, f.parent), second.RunID, "read", sessionlog.RunDone)
	fixtureExecution(t, g, requireSessionSnapshot(t, g, f.parent), "intervening-run", "read", sessionlog.RunDone)
	fixtureExecution(t, g, requireSessionSnapshot(t, g, f.parent), "later-user-run", "read", sessionlog.RunDone)
	for range 2 {
		g = f.restart(t)
		if g.coordinationBusy(f.parent) || g.runSnapshot(f.parent).GetRunId() != "later-user-run" {
			t.Fatalf("expected both results settled, notices %t %t, parent %v, queue %+v", g.hasReportReceipt(first), g.hasReportReceipt(second), g.runSnapshot(f.parent), g.coordinationSnapshot().Pending[f.parent])
		}
		for _, id := range []string{a.RunID, b.RunID, "result-" + first.ID} {
			if n := noticeCopies(t, g, f.parent, id); n != 1 {
				t.Fatalf("expected one %q notice, got %d", id, n)
			}
		}
	}
}

func TestCoordinationRecoveryRequiresExplicitStopForUnknownExecution(t *testing.T) {
	f := restartFixture(t)
	settingsFixture(t, f.g, f.project, &clefpb.CoordinationLimits{Concurrency: new(uint32(1)), Repairs: new(uint32(0))})
	result := f.child(t, "No receipt", sessionlog.RunRunning)
	g := f.restart(t)
	current := settingsFixture(t, g, f.project, nil)
	if current.Active != 1 || current.Effective.GetRepairs() != 0 || len(current.Inspections) != 1 || !current.Inspections[0].StopRequired {
		t.Fatal(current)
	}
	inspection := current.Inspections[0]
	if len(inspection.ThreadIds) != 1 || inspection.ThreadIds[0] != result.ThreadID || g.runSnapshot(result.ThreadID).GetStatus() != runUnknown {
		t.Fatal(inspection)
	}
	if act := g.orch.Proposal(result.ThreadID); !act.GetNeedsInspection() || act.GetRunId() != result.RunID {
		t.Fatalf("unbound inspection: %v", act)
	}
	if _, err := g.reserveThread(f.project, f.parent, orchestration.Assignment{}, nil); err == nil {
		t.Fatal("unknown run released its slot")
	}
	if err := resolveFixtureInspection(t, g, f.project, inspection.Id, false); err == nil {
		t.Fatal("viewing cleared unconfirmed work")
	}
	g = f.restart(t)
	if n := noticeCopies(t, g, f.parent, "inspection-"+inspection.Id); n != 1 {
		t.Fatalf("inspection posted %d times", n)
	}
	restore := blockCoordinationSave(t, g)
	err := resolveFixtureInspection(t, g, f.project, inspection.Id, true)
	restore()
	if err == nil || noticeCopies(t, g, f.parent, "inspected-"+inspection.Id) != 1 {
		t.Fatal("missing durable inspection receipt")
	}
	g = f.restart(t)
	current = settingsFixture(t, g, f.project, nil)
	if current.Active != 0 || len(current.Inspections) != 0 || g.runSnapshot(result.ThreadID).GetStatus() != sessionlog.RunStopped {
		t.Fatal(current)
	}
	if act := g.orch.Proposal(result.ThreadID); act.GetNeedsInspection() || act.GetStatus() != clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED {
		t.Fatal(act)
	}
	g = f.restart(t)
	if act := g.orch.Proposal(result.ThreadID); act.GetNeedsInspection() || act.GetStatus() != clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED {
		t.Fatal("inspection changed after second restart", act)
	}
	if err := resolveFixtureInspection(t, g, f.project, inspection.Id, true); err == nil {
		t.Fatal("obsolete inspection was applied twice")
	}
}

func TestCoordinationRecoveryRetainsConfirmedChildWithoutPromotingIt(t *testing.T) {
	f := restartFixture(t)
	result := f.child(t, "Read changes", sessionlog.RunDone)
	g := f.restart(t)
	current := settingsFixture(t, g, f.project, nil)
	if current.Active != 0 || len(current.Inspections) != 1 || current.Inspections[0].StopRequired {
		t.Fatal(current)
	}
	if item := g.orch.Proposal(result.ThreadID); item.GetStatus() != clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED || item.RunId != result.RunID {
		t.Fatal(item)
	}
	if g.runSnapshot(f.parent) != nil || noticeCopies(t, g, f.parent, result.RunID) != 1 {
		t.Fatal("recovery issued another turn or missed the child report")
	}
}

func TestCoordinationNoticeDedupeAcrossRestarts(t *testing.T) {
	f := restartFixture(t)
	evt := ghplugin.PRWatchEvent{SessionID: f.parent, Mode: "watch", NoticeID: "observation-one", Ref: ghplugin.PRRef{Owner: "example", Repo: "test", Number: 35}}
	evt.CurrentStatus.HeadSHA = "head-a"
	for range 2 {
		if err := f.g.handleGitHubPRWatchEvent(evt); err != nil {
			t.Fatal(err)
		}
		f.restart(t)
	}
	if noticeCopies(t, f.g, f.parent, evt.NoticeID) != 1 {
		t.Fatal("duplicate observation")
	}
	evt.NoticeID = "observation-two"
	evt.CurrentStatus.HeadSHA = "head-b"
	if err := f.g.handleGitHubPRWatchEvent(evt); err != nil {
		t.Fatal(err)
	}
	if noticeCopies(t, f.g, f.parent, evt.NoticeID) != 1 {
		t.Fatal("lost a later result")
	}
	evt.NoticeID = ""
	if err := f.g.handleGitHubPRWatchEvent(evt); err == nil {
		t.Fatal("accepted a notice without result identity")
	}
}

func TestCoordinationRestoreOnlyUnacceptedSuggestions(t *testing.T) {
	for _, accepted := range []bool{false, true} {
		f := restartFixture(t)
		g := f.g
		parent := requireSessionSnapshot(t, g, f.parent)
		fixtureExecution(t, g, parent, "suggest", proposeMode, sessionlog.RunDone)
		parent = requireSessionSnapshot(t, g, f.parent)
		item, err := g.orch.AddProposal(&clefpb.SubagentActivity{
			Id: "proposal", ParentSessionId: f.parent, RunId: "suggest", ToolId: "claude", Prompt: "Inspect",
			Proposal: &clefpb.ThreadProposal{RequestRunId: "suggest", Epoch: parent.Epoch}, Status: clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING,
		}, 1)
		if err != nil {
			t.Fatal(err)
		}
		req := &clefpb.SendPromptRequest{SessionId: f.parent, ToolId: "claude", WorkspaceMode: startThreadsMode}
		if err = g.reserveThreadBatch(parent, req, "start", []*clefpb.SubagentActivity{item}); err != nil {
			t.Fatal(err)
		}
		if accepted {
			fixtureExecution(t, g, parent, "start", startThreadsMode, sessionlog.RunAccepted)
		}
		want := clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING
		if accepted {
			want = clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
		}
		for range 2 {
			g = f.restart(t)
			current := g.orch.Proposal("proposal")
			state := g.coordinationSnapshot()
			if current.GetStatus() != want || state.ActiveCount(f.project) != 0 || len(state.Pending) > 0 {
				t.Fatalf("accepted %v expected %s, got %v, state %+v", accepted, want, current, state)
			}
			if !accepted && (current.RunId != "suggest" || current.Summary != "") {
				t.Fatal("did not restore a fresh confirmation", current)
			}
		}
	}
}

func TestCoordinationRecoveredEditNeedsInspectionWithoutStop(t *testing.T) {
	f := restartFixture(t)
	result := f.child(t, "Edit", sessionlog.RunDone)
	if err := f.g.commitCoordination(func(s *orchestration.Ledger) error {
		s.ActiveWaves["batch"].Slots[0].Write = true
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	g := f.restart(t)
	settings := settingsFixture(t, g, f.project, nil)
	if len(settings.Inspections) != 1 || settings.Inspections[0].StopRequired || settings.Active != 0 {
		t.Fatal(settings)
	}
	if act := g.orch.Proposal(result.ThreadID); !act.GetNeedsInspection() || act.GetEmptyDelivery() {
		t.Fatal("missing manifest became an empty delivery", act)
	}
	if err := resolveFixtureInspection(t, g, f.project, settings.Inspections[0].Id, false); err != nil {
		t.Fatal(err)
	}
	if act := f.restart(t).orch.Proposal(result.ThreadID); act.GetNeedsInspection() || act.GetStatus() != clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED {
		t.Fatal("inspection promoted missing evidence", act)
	}
}
