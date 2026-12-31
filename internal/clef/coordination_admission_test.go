package clef

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func registerFixtureSlot(t *testing.T, g *Gateway, project, parent, thread, wave, policy string) {
	t.Helper()
	r, err := g.reserveThread(project, parent, orchestration.Assignment{ThreadID: thread, WaveID: wave, WakePolicy: policy}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := g.commitCoordination(func(s *orchestration.Ledger) error {
		_, slot := s.Slot(r)
		slot.RunID = "run-" + thread
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	g.recordThreadSubagentStart(parent, &clefpb.Session{Id: thread}, "claude", "Read fixture", 1, "run-"+thread, "read", "")
}

func (g *Gateway) fixtureDelivery(parent string, result orchestration.Summary) *clefpb.SubagentActivity {
	return g.threadCompletionActivity(parent, &clefpb.Session{Id: result.ThreadID}, "claude", "Read fixture", result, nil, 1)
}

func completeFixtureSlot(t *testing.T, g *Gateway, project, parent, wave string, report orchestration.Summary) {
	t.Helper()
	if err := g.completeAsyncThreadInWave(project, parent, wave, report, g.fixtureDelivery(parent, report)); err != nil {
		t.Fatal(err)
	}
}

func dispatchFixtureThread(t *testing.T, g *Gateway, project, parent, child, prompt string) {
	t.Helper()
	raw, err := json.Marshal(orchestration.AssignmentInput{ThreadID: child, CLI: "claude", Prompt: prompt})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := g.coordDispatchThread(t.Context(), project, parent, raw); err != nil {
		t.Fatal(err)
	}
}

func fixtureExecution(t *testing.T, g *Gateway, child *clefpb.Session, run, mode, status string) {
	t.Helper()
	if child == nil {
		t.Fatal("execution fixture requires an existing session")
	}
	event := g.dispatchedPrompt(child, run, child.ToolId, "Run a fixture assignment")
	event.Run = g.acceptedFact(run, &clefpb.SendPromptRequest{SessionId: child.Id, ToolId: child.ToolId, WorkspaceMode: mode})
	if _, _, err := g.recordUserEvent(event); err != nil {
		t.Fatal(err)
	}
	if status == sessionlog.RunAccepted {
		return
	}
	if err := g.appendPhase(child.Id, run, sessionlog.RunRunning); err != nil {
		t.Fatal(err)
	}
	if status == sessionlog.RunRunning {
		return
	}
	if err := g.appendPhase(child.Id, run, status); err != nil {
		t.Fatal(err)
	}
}

func (e *waveTestEnv) dispatch(input map[string]any) (map[string]any, error) {
	return callCoordToolDirect(e.client, e.coordCfg.SocketPath, e.coordCfg.Token, e.project.Id, e.mainID, dispatchThreadTool, input)
}

func TestCoordinationContendedSlotRemainsOccupiedUntilExit(t *testing.T) {
	env := newWaveTestEnv(t)
	g, p := env.gw, env.project.Id
	settingsFixture(t, g, p, &clefpb.CoordinationLimits{Concurrency: new(uint32(1))})
	started := make(chan string, 2)
	stopped := make(chan string, 2)
	release := make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	g.toolExecHook = func(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.SessionId == env.mainID {
			return proposalTestHook(ctx, req)
		}
		started <- req.SessionId
		select {
		case <-ctx.Done():
			stopped <- req.SessionId
		case <-release:
			return parsedCLIOutput{}, nil
		}
		<-release
		return parsedCLIOutput{}, ctx.Err()
	}
	barrier := make(chan struct{})
	failed := make(chan string, 2)
	var callers sync.WaitGroup
	for _, wait := range []bool{false, true} {
		callers.Go(func() {
			<-barrier
			if _, err := env.dispatch(map[string]any{"prompt": "Inspect the build", "title": "Build", "wait": wait}); err != nil {
				failed <- err.Error()
			}
		})
	}
	close(barrier)
	thread := waitPromptChannel(t, started, "winning assignment")
	if rejection := waitPromptChannel(t, failed, "capacity rejection"); !strings.Contains(rejection, "concurrency limit") {
		t.Fatal(rejection)
	}
	if got := len(g.collectSessionThreads(t.Context(), p)); got != 1 {
		t.Fatalf("created %d children for one slot", got)
	}
	run := g.runSnapshot(thread).GetRunId()
	if _, err := g.stopLocalRun(&clefpb.StopSessionRequest{SessionId: thread, ExpectedRunId: run}); err != nil {
		t.Fatal(err)
	}
	if waitPromptChannel(t, stopped, "cancellation") != thread || g.runSnapshot(thread).GetStatus() != runStopping {
		t.Fatal("the adapter has not exited")
	}
	if current := settingsFixture(t, g, p, nil); current.Active != 1 {
		t.Fatal(current)
	}
	if _, err := env.dispatch(map[string]any{"prompt": "Must wait for exit", "title": "Third"}); err == nil {
		t.Fatal("stopping freed capacity")
	}
	unblock()
	callers.Wait()
	g.asyncWG.Wait()
	if current := settingsFixture(t, g, p, nil); current.Active != 0 || g.runSnapshot(thread).GetStatus() != sessionlog.RunStopped {
		t.Fatalf("lost stop receipt or leaked occupancy: %v %v", current, g.runSnapshot(thread))
	}
}

func TestCoordinationReducedCapacityAndStaleCompletion(t *testing.T) {
	env := newWaveTestEnv(t)
	g, p, parent := env.gw, env.project.Id, env.mainID
	settingsFixture(t, g, p, &clefpb.CoordinationLimits{Concurrency: new(uint32(2))})
	registerFixtureSlot(t, g, p, parent, "a", "wave", orchestration.WakePolicyAllDone)
	if _, err := g.reserveThread(p, parent, orchestration.Assignment{ThreadID: "a", Wait: true}, nil); err == nil {
		t.Fatal("same thread acquired twice")
	}
	registerFixtureSlot(t, g, p, parent, "b", "wave", orchestration.WakePolicyAllDone)
	current := settingsFixture(t, g, p, &clefpb.CoordinationLimits{Concurrency: new(uint32(1))})
	if current.Active != 2 || current.Effective.GetConcurrency() != 1 {
		t.Fatal(current)
	}
	g.baseCancel()
	completeFixtureSlot(t, g, p, parent, "wave", orchestration.Summary{ThreadID: "a", RunID: "older", Status: "done"})
	if g.coordinationSettings(p, parent).Active != 2 {
		t.Fatal("a stale completion released another run")
	}
	completeFixtureSlot(t, g, p, parent, "wave", orchestration.Summary{ThreadID: "a", RunID: "run-a", Status: "done"})
	if _, err := g.reserveThread(p, parent, orchestration.Assignment{ThreadID: "c"}, nil); err == nil {
		t.Fatal("admitted while still at the reduced limit")
	}
	completeFixtureSlot(t, g, p, parent, "wave", orchestration.Summary{ThreadID: "b", RunID: "run-b", Status: "done"})
	if g.coordinationSettings(p, parent).Active != 0 {
		t.Fatal("completed slots were retained")
	}
	if _, err := g.reserveThread(p, parent, orchestration.Assignment{ThreadID: "c"}, nil); err != nil {
		t.Fatal(err)
	}
}

func TestCoordinationBatchCommitFailureKeepsSelection(t *testing.T) {
	env := newWaveTestEnv(t)
	g, p, parent := env.gw, env.project.Id, env.mainID
	ids := suggestTestThreads(t, env, "suggest", map[string]any{"prompt": "First"}, map[string]any{"prompt": "Second"})
	req := startTestThreads(env, ids...)
	original := []*clefpb.SubagentActivity{g.orch.Proposal(ids[0]), g.orch.Proposal(ids[1])}
	restore := blockCoordinationSave(t, g)
	_, err := g.claimThreadBatch(requireSessionSnapshot(t, g, parent), req, "run-reservation")
	restore()
	if err == nil || !strings.Contains(err.Error(), "reserve thread start") {
		t.Fatalf("expected a failed commit: %v", err)
	}
	if current := g.coordinationSettings(p, parent); current.Active != 0 || len(g.collectSessionThreads(t.Context(), p)) != 0 {
		t.Fatal(current)
	}
	for i, id := range ids {
		if !proto.Equal(g.orch.Proposal(id), original[i]) {
			t.Fatal("failed save consumed a suggestion")
		}
	}
	if _, err := g.claimThreadBatch(requireSessionSnapshot(t, g, parent), req, "run-reservation"); err != nil {
		t.Fatal(err)
	}
	if current := g.coordinationSettings(p, parent); current.Active != 2 {
		t.Fatal(current)
	}
	g.finishDispatch(parent, "run-reservation")
	if current := g.coordinationSettings(p, parent); current.Active != 0 {
		t.Fatal(current)
	}
}

func TestCoordinationGoalAndDispatchHaveOneOwner(t *testing.T) {
	env := newWaveTestEnv(t)
	g, p, parent := env.gw, env.project.Id, env.mainID
	sess := requireSessionSnapshot(t, g, parent)
	sess.Goal = &clefpb.SessionGoal{Status: goalActive}
	barrier := make(chan struct{})
	result := make(chan error, 2)
	go func() { <-barrier; result <- g.storeGoal(sess, &goalPermit{}) }()
	go func() {
		<-barrier
		_, err := g.reserveThread(p, parent, orchestration.Assignment{}, nil)
		result <- err
	}()
	close(barrier)
	a, b := <-result, <-result
	if (a == nil) == (b == nil) {
		t.Fatalf("expected one owner, got %v and %v", a, b)
	}
	if (requireSessionSnapshot(t, g, parent).GetGoal().GetStatus() == goalActive) == (g.coordinationSettings(p, parent).Active > 0) {
		t.Fatal("automatic owners overlap")
	}
}

func TestCoordinationRevocationBeforeDispatch(t *testing.T) {
	env := newWaveTestEnv(t)
	g, p, parent := env.gw, env.project.Id, env.mainID
	if _, err := env.dispatch(map[string]any{"wave_id": "run-spoof", "title": "External", "prompt": "Read"}); err == nil {
		t.Fatal("explicit wave claimed coordinator authority")
	}
	child, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: p, ParentSessionId: parent, ToolId: "claude", Title: "Worker"})
	if err != nil {
		t.Fatal(err)
	}
	r, err := g.reserveThread(p, parent, orchestration.Assignment{ThreadID: child.Id, Wait: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	const run = "run-before-permission-change"
	if err := g.bindReservation(r, child, run); err != nil {
		t.Fatal(err)
	}
	req := &clefpb.SendPromptRequest{SessionId: child.Id, ToolId: child.ToolId, WorkspaceMode: "read", Prompt: "Inspect"}
	peer := &peerConn{peer: PeerContext{Transport: "unix-socket"}}
	permission := g.permissionFor(peer, req)
	if err := g.recordChildDispatch(t.Context(), child, parent, run, orchestration.Assignment{}, req); err != nil {
		t.Fatal(err)
	}
	guard := func() error { return g.guardDispatch(r, run, req, permission) }
	if err := guard(); err != nil {
		t.Fatal(err)
	}
	_, err = g.changeAgentPermission(peer, &clefpb.AgentPermissionChange{ToolId: child.ToolId, SessionId: child.Id, Mode: auth.AgentAsk, Revision: g.guardianSnapshot().GetRevision()})
	if err != nil {
		t.Fatal(err)
	}
	if err := g.markAuthorizedDispatch(withLaunchGuard(t.Context(), guard), child.Id, run); err == nil || !strings.Contains(err.Error(), "permission changed") {
		t.Fatalf("revoked permission at the launch boundary: %v", err)
	}
	g.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		t.Error("revoked turn reached execution")
		return parsedCLIOutput{}, nil
	}
	summary := g.runChild(t.Context(), threadExecution{reservation: r, child: child, run: run, request: req, permission: permission})
	if summary.Status != sessionlog.RunFailed || g.executionReceipt(child.Id, run) != sessionlog.RunFailed || g.coordinationSettings(p, parent).Active != 0 {
		t.Fatalf("denied turn left an open admission: %+v", summary)
	}
}

func TestCoordinationQueuedWorkRespectsOriginalStopAfterNewTurn(t *testing.T) {
	env := newWaveTestEnv(t)
	g, project, parent := env.gw, env.project.Id, env.mainID
	child, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: project, ParentSessionId: parent, ToolId: "claude", Title: "Worker"})
	if err != nil {
		t.Fatal(err)
	}
	release := make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	queued, err := g.cfg.Loop.Enqueue(t.Context(), child.Id, func(context.Context) error {
		<-release
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	g.toolExecHook = func(_ context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		t.Errorf("canceled coordinator launched %s", req.SessionId)
		return parsedCLIOutput{}, nil
	}
	const origin = "run-stopped"
	in := &clefpb.SendPromptRequest{SessionId: parent, ToolId: "claude", WorkspaceMode: "coordinate"}
	if _, err = g.reserveRun(t.Context(), origin, in); err != nil {
		t.Fatal(err)
	}
	g.turnModes.Store(parent, "coordinate")
	if err = g.markDispatch(parent, origin); err != nil {
		t.Fatal(err)
	}
	dispatchFixtureThread(t, g, project, parent, child.Id, "Inspect")
	if _, err = g.stopLocalRun(&clefpb.StopSessionRequest{SessionId: parent, ExpectedRunId: origin}); err != nil {
		t.Fatal(err)
	}
	if g.guardOrigin(parent, origin) == nil {
		t.Fatal("stop lost before exit")
	}
	g.finishDispatch(parent, origin)
	if err = g.finishLocalRun(in, origin, nil, nil, 0); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	g.turnModes.Delete(parent)
	for _, run := range []string{"later", "latest"} {
		fixtureExecution(t, g, requireSessionSnapshot(t, g, parent), run, "read", sessionlog.RunDone)
	}
	if g.guardOrigin(parent, origin) == nil || g.guardOrigin(parent, "later") != nil {
		t.Fatal("launch did not use the original receipt")
	}
	unblock()
	if err = <-queued; err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	state := g.coordinationSnapshot()
	if g.runSnapshot(child.Id).GetStatus() != sessionlog.RunFailed || state.ActiveCount(project) != 0 || len(state.Pending[parent]) != 0 {
		t.Fatalf("stopped assignment leaked: %v %+v", g.runSnapshot(child.Id), state)
	}
}
