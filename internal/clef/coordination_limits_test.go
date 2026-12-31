package clef

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
)

func requestLimits(t *testing.T, g *Gateway, project, revision string, values *clefpb.CoordinationLimits) (*clefpb.CoordinationSettingsResponse, error) {
	t.Helper()
	in := &clefpb.CoordinationSettingsRequest{ProjectId: project, ExpectedRevision: revision, Overrides: values}
	return requestCoordinationSettings(t, g, in)
}

func requestCoordinationSettings(t *testing.T, g *Gateway, in *clefpb.CoordinationSettingsRequest) (*clefpb.CoordinationSettingsResponse, error) {
	t.Helper()
	out, err := invokePeerOp(t, g, PeerContext{Transport: "unix-socket"}, clefpb.ClefOp_CLEF_OP_COORDINATION_SETTINGS, in)
	if err != nil {
		return nil, err
	}
	return out.(*clefpb.CoordinationSettingsResponse), nil
}

func settingsFixture(t *testing.T, g *Gateway, project string, values *clefpb.CoordinationLimits) *clefpb.CoordinationSettingsResponse {
	t.Helper()
	current, err := requestLimits(t, g, project, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if values == nil {
		return current
	}
	next, err := requestLimits(t, g, project, current.Revision, values)
	if err != nil {
		t.Fatal(err)
	}
	return next
}

func blockCoordinationSave(t *testing.T, g *Gateway) func() {
	t.Helper()
	path := g.stateMetaPath()
	saved := path + ".previous"
	if err := os.Rename(path, saved); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	return func() {
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(saved, path); err != nil {
			t.Fatal(err)
		}
	}
}

func TestCoordinationSettingsInheritanceAndCAS(t *testing.T) {
	env := newWaveTestEnv(t)
	g, project := env.gw, env.project.Id
	old := settingsFixture(t, g, project, nil)
	if !proto.Equal(old.Effective, (orchestration.Limits{Suggestions: 4, Starts: 2, Concurrency: 6, Waves: 5, Repairs: 2}).Message()) {
		t.Fatal(old)
	}
	settingsFixture(t, g, "", &clefpb.CoordinationLimits{Concurrency: new(uint32(3)), Suggestions: new(uint32(5)), Repairs: new(uint32(1))})
	_, err := requestLimits(t, g, project, old.Revision, &clefpb.CoordinationLimits{})
	var remote *RemoteRPCError
	if !errors.As(err, &remote) || remote.Reason != "COORDINATION_REVISION_CHANGED" {
		t.Fatalf("stale project write after defaults changed: %v", err)
	}
	next := settingsFixture(t, g, project, &clefpb.CoordinationLimits{Starts: new(uint32(4)), Repairs: new(uint32(0))})
	if next.GetInherited().GetRepairs() != 1 || next.Overrides.Concurrency != nil || next.Effective.GetConcurrency() != 3 || next.Effective.Repairs == nil || next.Effective.GetRepairs() != 0 {
		t.Fatal(next)
	}
	main := g.sessionSnapshot(env.mainID)
	if main == nil || !strings.Contains(g.proposalSystemPrompt(main), "at most 5") {
		t.Fatal("planner does not share the project suggestion limit")
	}
	current, err := requestLimits(t, g, project, next.Revision, &clefpb.CoordinationLimits{})
	if err != nil || !proto.Equal(current.Inherited, current.Effective) || current.Revision == next.Revision {
		t.Fatalf("failed to restore inheritance: %v %v", current, err)
	}
	if _, err := requestLimits(t, g, project, next.Revision, &clefpb.CoordinationLimits{}); err == nil {
		t.Fatal("stale second writer was accepted")
	}
}

func TestCoordinationSettingsLocalBoundaryAndDurability(t *testing.T) {
	env := newWaveTestEnv(t)
	g, p := env.gw, env.project.Id
	for _, op := range []clefpb.ClefOp{clefpb.ClefOp_CLEF_OP_COORDINATION_SETTINGS, clefpb.ClefOp_CLEF_OP_COORDINATION_RESOLVE} {
		if _, err := invokePeerOp(t, g, PeerContext{Transport: "wss"}, op, nil); err == nil {
			t.Fatalf("paired peer reached %v", op)
		}
	}
	old := settingsFixture(t, g, p, nil)
	for _, v := range []*clefpb.CoordinationLimits{
		{Starts: new(uint32(0))}, {Concurrency: new(uint32(0))}, {Suggestions: new(uint32(33))}, {Waves: new(uint32(51))}, {Repairs: new(uint32(11))},
	} {
		if _, err := requestLimits(t, g, p, old.Revision, v); err == nil {
			t.Fatalf("accepted %v", v)
		}
	}
	restore := blockCoordinationSave(t, g)
	_, err := requestLimits(t, g, p, old.Revision, &clefpb.CoordinationLimits{Repairs: new(uint32(0))})
	restore()
	if err == nil || !proto.Equal(old, settingsFixture(t, g, p, nil)) {
		t.Fatal("failed save exposed new settings")
	}
	saved := settingsFixture(t, g, p, &clefpb.CoordinationLimits{Repairs: new(uint32(0))})
	restored := reloadCoordinationPolicies(t, g)
	if !proto.Equal(saved, restored.coordinationSettings(p, env.mainID)) {
		t.Fatal("lost explicit zero or policy revision on restart")
	}
}

func reloadCoordinationPolicies(t *testing.T, g *Gateway) *Gateway {
	t.Helper()
	data, err := os.ReadFile(g.stateMetaPath())
	if err != nil {
		t.Fatal(err)
	}
	var disk persistedGatewayState
	if err := json.Unmarshal(data, &disk); err != nil {
		t.Fatal(err)
	}
	restored := &Gateway{ledger: orchestration.NewLedger()}
	if err := restored.restoreCoordinationPolicies(disk.CoordinationPolicies); err != nil {
		t.Fatal(err)
	}
	return restored
}

func TestCoordinationSettingsDynamicBatchAndLegacyBounds(t *testing.T) {
	env := newWaveTestEnv(t)
	g, p := env.gw, env.project.Id
	old := settingsFixture(t, g, p, nil)
	saved := settingsFixture(t, g, p, &clefpb.CoordinationLimits{Starts: new(uint32(3)), Concurrency: new(uint32(3))})
	ids := suggestTestThreads(t, env, "suggest", map[string]any{"prompt": "First"}, map[string]any{"prompt": "Second"}, map[string]any{"prompt": "Third"})
	req := startTestThreads(env, ids...)
	if _, err := submitProjectRequest(t, env, req, "legacy"); err == nil {
		t.Fatal("legacy client expanded its implicit grant")
	}
	req.CoordinationRevision = old.Revision
	if _, err := submitProjectRequest(t, env, req, "stale"); err == nil {
		t.Fatal("accepted obsolete limits")
	}
	g.toolExecHook = proposalTestHook
	req.CoordinationRevision = saved.Revision
	if _, err := submitProjectRequest(t, env, req, "fresh"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	for _, id := range ids {
		if g.orch.Proposal(id).GetProposal().GetChildRunId() == "" {
			t.Fatalf("lost assignment %s", id)
		}
	}
	if current := settingsFixture(t, g, p, nil); current.Active != 0 || current.WavesUsed != 1 {
		t.Fatal(current)
	}
}

func TestCoordinationDirectGrantDoesNotGrowAfterSubmission(t *testing.T) {
	env := newWaveTestEnv(t)
	g, p, parent := env.gw, env.project.Id, env.mainID
	saved := settingsFixture(t, g, p, &clefpb.CoordinationLimits{Concurrency: new(uint32(1)), Repairs: new(uint32(0)), Waves: new(uint32(1))})
	before := orchestration.Wake{ID: "older-result", ParentSessionID: parent, ProjectID: p, Stage: orchestration.WakeInspection}
	if err := g.commitCoordination(func(s *orchestration.Ledger) error {
		s.Pending[parent] = []orchestration.Wake{before}
		s.Depths[parent] = 4
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	started := make(chan string, 1)
	release := make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	defer unblock()
	g.toolExecHook = func(_ context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		started <- g.dispatchRun(in.SessionId)
		<-release
		return parsedCLIOutput{Text: "No changes"}, nil
	}
	in := &clefpb.SendPromptRequest{SessionId: parent, WorkspaceMode: "coordinate", ToolId: "claude", Prompt: "Inspect the project", CoordinationRevision: saved.Revision}
	response, err := submitProjectRequest(t, env, in, "direct")
	if err != nil {
		t.Fatal(err)
	}
	run := waitPromptChannel(t, started, "coordinator")
	if run != response.RunId {
		t.Fatal("missing dispatch authority")
	}
	current := settingsFixture(t, g, p, &clefpb.CoordinationLimits{Concurrency: new(uint32(3)), Repairs: new(uint32(3)), Waves: new(uint32(8))})
	if current.WavesUsed != 0 || len(current.Inspections) != 1 || current.Inspections[0].Id != before.ID {
		t.Fatal("user submission consumed older results")
	}
	setCoordinationMode(t, g, p, new(true))
	first, err := g.reserveThread(p, parent, orchestration.Assignment{WaveID: run, ThreadID: "first"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	wave := g.coordinationSnapshot().ActiveWaves[run]
	if wave == nil {
		t.Fatalf("missing active wave for run %q", run)
	}
	if wave.Limits.Concurrency != 1 || wave.Limits.Repairs != 0 || wave.Limits.Waves != 1 {
		t.Fatal(wave)
	}
	if _, err := g.reserveThread(p, parent, orchestration.Assignment{WaveID: run, ThreadID: "second"}, nil); err == nil {
		t.Fatal("old grant grew")
	}
	g.abandonReservation(first)
	unblock()
	g.asyncWG.Wait()
	if g.runSnapshot(parent).GetStatus() != "done" {
		t.Fatal("manual mode interrupted a previously authorized run")
	}
	setCoordinationMode(t, g, p, nil)
	if _, err := submitProjectRequest(t, env, in, "old-policy"); err == nil {
		t.Fatal("stale direct grant was accepted")
	}
	if response, err := submitProjectRequest(t, env, in, "direct"); err != nil || response.RunId != run {
		t.Fatalf("policy change invalidated receipt replay: %v %v", response, err)
	}
	in.Prompt = "Different content"
	if _, err := submitProjectRequest(t, env, in, "direct"); err == nil {
		t.Fatal("a key was reused for another request")
	}
}

func TestCoordinationFastCompletionDoesNotExpandBatch(t *testing.T) {
	env := newWaveTestEnv(t)
	g, p, parent := env.gw, env.project.Id, env.mainID
	settingsFixture(t, g, p, &clefpb.CoordinationLimits{Concurrency: new(uint32(1))})
	g.turnModes.Store(parent, "coordinate")
	end := g.beginSessionRun(parent, "run-batch")
	defer end()
	registerFixtureSlot(t, g, p, parent, "first", "run-batch", orchestration.WakePolicyAllDone)
	completeFixtureSlot(t, g, p, parent, "run-batch", orchestration.Summary{ThreadID: "first", RunID: "run-first", Status: "done"})
	if g.coordinationSettings(p, parent).Active != 0 {
		t.Fatal("finished job still occupies capacity")
	}
	if _, err := g.reserveThread(p, parent, orchestration.Assignment{ThreadID: "second", WaveID: "run-batch"}, nil); err == nil {
		t.Fatal("fast completions allowed additional starts in the same batch")
	}
}

func TestCoordinationUnknownOutcomeKeepsOriginalStartLimit(t *testing.T) {
	env := newWaveTestEnv(t)
	g, p, parent := env.gw, env.project.Id, env.mainID
	settingsFixture(t, g, p, &clefpb.CoordinationLimits{Concurrency: new(uint32(1))})
	g.turnModes.Store(parent, "coordinate")
	end := g.beginSessionRun(parent, "run-batch")
	defer end()
	registerFixtureSlot(t, g, p, parent, "first", "run-batch", orchestration.WakePolicyAllDone)
	g.baseCancel()
	completeFixtureSlot(t, g, p, parent, "run-batch", orchestration.Summary{ThreadID: "first", RunID: "run-first", Status: runUnknown, NeedsInspection: true})
	policy := settingsFixture(t, g, p, &clefpb.CoordinationLimits{Concurrency: new(uint32(2))})
	if policy.Active != 1 || len(policy.Inspections) != 1 {
		t.Fatal(policy)
	}
	if _, err := g.reserveThread(p, parent, orchestration.Assignment{ThreadID: "other", WaveID: "run-batch"}, nil); err == nil {
		t.Fatal("inspection followed by higher policy replenished an existing batch")
	}
	snapshot := g.coordinationSnapshot()
	g.orch.RecoverWaves(&snapshot, g.recoverChild)
	if len(snapshot.Pending[parent]) != 1 {
		t.Fatalf("recovered empty batch as a separate responsibility: %v", snapshot.Pending)
	}
	g.finishDispatch(parent, "run-batch")
	if len(g.coordinationSnapshot().ActiveWaves) != 0 {
		t.Fatal("closed batch was retained")
	}
}
