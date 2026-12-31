package clef

import (
	"errors"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
)

func setCoordinationMode(t *testing.T, g *Gateway, project string, manual *bool) *clefpb.CoordinationSettingsResponse {
	t.Helper()
	before := settingsFixture(t, g, project, nil)
	after, err := requestCoordinationSettings(t, g, &clefpb.CoordinationSettingsRequest{
		ProjectId: project, ExpectedRevision: before.Revision, Manual: manual, InheritMode: manual == nil,
	})
	if err != nil {
		t.Fatal(err)
	}
	if after.Revision == before.Revision || (after.Manual == nil) != (manual == nil) || manual != nil && after.GetManual() != *manual {
		t.Fatalf("incorrect mode receipt: %v", after)
	}
	if !proto.Equal(before.Overrides, after.Overrides) || !proto.Equal(before.Effective, after.Effective) || !proto.Equal(before.Inherited, after.Inherited) {
		t.Fatalf("mode change modified limits: %v -> %v", before, after)
	}
	return after
}

func requireCoordinationConflict(t *testing.T, err error) {
	t.Helper()
	var remote *RemoteRPCError
	if !errors.As(err, &remote) || remote.Reason != "COORDINATION_REVISION_CHANGED" || remote.Code != clefpb.StatusCode_STATUS_CODE_ABORTED {
		t.Fatalf("expected coordination policy conflict, got %v", err)
	}
}

func TestCoordinationModeAdmission(t *testing.T) {
	env := newWaveTestEnv(t)
	g, p := env.gw, env.project.Id
	g.toolExecHook = proposalTestHook
	old := settingsFixture(t, g, p, nil)
	if old.Manual != nil || old.InheritedManual == nil || old.GetInheritedManual() {
		t.Fatalf("expected automatic by default: %v", old)
	}
	in := &clefpb.SendPromptRequest{SessionId: env.mainID, ToolId: "claude", WorkspaceMode: "coordinate", Prompt: "Check workspace", CoordinationRevision: old.Revision}
	accepted, err := submitProjectRequest(t, env, in, "automatic")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	current := setCoordinationMode(t, g, p, new(true))
	if replay, err := submitProjectRequest(t, env, in, "automatic"); err != nil || replay.RunId != accepted.RunId {
		t.Fatalf("mode change lost receipt: %v %v", replay, err)
	}
	for key, revision := range map[string]string{"stale": old.Revision, "legacy": "", "current": current.Revision} {
		in.CoordinationRevision = revision
		_, err := submitProjectRequest(t, env, in, key)
		requireCoordinationConflict(t, err)
		if _, found := g.cfg.Sessions.RecordedEvent(env.mainID, key); found {
			t.Fatalf("recorded rejected automatic send %s", key)
		}
	}
	in.WorkspaceMode, in.CoordinationRevision = "read", ""
	if _, err := submitProjectRequest(t, env, in, "read"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	ids := suggestTestThreads(t, env, "suggest", map[string]any{"prompt": "Review changes"})
	g.toolExecHook = proposalTestHook
	if _, err := submitProjectRequest(t, env, startTestThreads(env, ids...), "start"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if g.orch.Proposal(ids[0]).GetProposal().GetChildRunId() == "" {
		t.Fatal("manual start did not launch the approved assignment")
	}
	in.WorkspaceMode = "coordinate"
	in.CoordinationRevision = setCoordinationMode(t, g, p, new(false)).Revision
	if _, err := submitProjectRequest(t, env, in, "explicit-auto"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
}

func TestCoordinationModeInheritanceAndRestart(t *testing.T) {
	env := newWaveTestEnv(t)
	g, p := env.gw, env.project.Id
	global := setCoordinationMode(t, g, "", new(true))
	if global.InheritedManual == nil || global.GetInheritedManual() {
		t.Fatal("global mode must inherit automatic")
	}
	parent := g.sessionSnapshot(env.mainID)
	if parent == nil {
		t.Fatal("missing coordinator for the manual policy")
	}
	_, err := g.coordinatorGrant(parent, &clefpb.SendPromptRequest{WorkspaceMode: "coordinate"})
	requireCoordinationConflict(t, err)
	auto := setCoordinationMode(t, g, p, new(false))
	if !auto.GetInheritedManual() || auto.Overrides != nil {
		t.Fatal(auto)
	}
	restored := reloadCoordinationPolicies(t, g)
	if !proto.Equal(auto, restored.coordinationSettings(p, env.mainID)) || restored.ledger.Manual(p) || !restored.ledger.Manual("other") {
		t.Fatal("mode-only policy lost presence or affected another project")
	}
	cleared := setCoordinationMode(t, g, p, nil)
	restored = reloadCoordinationPolicies(t, g)
	if !proto.Equal(cleared, restored.coordinationSettings(p, env.mainID)) || !restored.ledger.Manual(p) {
		t.Fatal("clearing mode lost revision or inheritance")
	}
	setCoordinationMode(t, g, "", nil)
	legacy := settingsFixture(t, g, p, &clefpb.CoordinationLimits{Repairs: new(uint32(0)), Waves: new(uint32(3))})
	if legacy.Manual != nil || legacy.GetInheritedManual() || legacy.Effective.Repairs == nil || legacy.Effective.GetRepairs() != 0 {
		t.Fatal(legacy)
	}
	setCoordinationMode(t, g, p, new(true))
	updated := settingsFixture(t, g, p, &clefpb.CoordinationLimits{Starts: new(uint32(1))})
	if !updated.GetManual() || updated.Effective.GetStarts() != 1 || updated.Overrides.Repairs != nil {
		t.Fatalf("legacy numeric write did not preserve manual mode: %v", updated)
	}
}

func TestCoordinationModeWriteConflicts(t *testing.T) {
	env := newWaveTestEnv(t)
	g, p := env.gw, env.project.Id
	old := settingsFixture(t, g, p, nil)
	change := &clefpb.CoordinationSettingsRequest{ProjectId: p, ExpectedRevision: old.Revision, Manual: new(true)}
	setCoordinationMode(t, g, "", new(true))
	_, err := requestCoordinationSettings(t, g, change)
	requireCoordinationConflict(t, err)
	current := settingsFixture(t, g, p, nil)
	auto := setCoordinationMode(t, g, p, new(false))
	_, err = requestLimits(t, g, p, current.Revision, &clefpb.CoordinationLimits{})
	requireCoordinationConflict(t, err)
	for _, in := range []*clefpb.CoordinationSettingsRequest{
		{Manual: new(false), InheritMode: true},
		{Manual: new(false), Overrides: &clefpb.CoordinationLimits{}},
		{InheritMode: true, Overrides: &clefpb.CoordinationLimits{}},
	} {
		in.ProjectId, in.ExpectedRevision = p, auto.Revision
		if _, err := requestCoordinationSettings(t, g, in); err == nil {
			t.Fatalf("ambiguous write accepted: %v", in)
		}
	}
	change.ExpectedRevision = auto.Revision
	restore := blockCoordinationSave(t, g)
	_, err = requestCoordinationSettings(t, g, change)
	restore()
	if err == nil || !proto.Equal(auto, settingsFixture(t, g, p, nil)) {
		t.Fatal("failed write exposed a different mode or revision")
	}
}
