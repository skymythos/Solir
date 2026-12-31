package clef

import (
	"errors"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
)

func TestCoordinationThreadPreferenceDurability(t *testing.T) {
	env := newWaveTestEnv(t)
	g, project := env.gw, env.project.Id
	initial := settingsFixture(t, g, project, &clefpb.CoordinationLimits{Concurrency: new(uint32(3))})
	before, err := requestCoordinationSettings(t, g, &clefpb.CoordinationSettingsRequest{ProjectId: project, ExpectedRevision: initial.Revision, Manual: new(true)})
	if err != nil {
		t.Fatal(err)
	}
	preference := &clefpb.ThreadPreference{ToolId: "claude", Model: "compact", Effort: "high"}
	request := &clefpb.CoordinationSettingsRequest{ProjectId: project, ExpectedRevision: before.Revision, NewThreads: preference}
	restore := blockCoordinationSave(t, g)
	_, err = requestCoordinationSettings(t, g, request)
	restore()
	if err == nil || !proto.Equal(before, settingsFixture(t, g, project, nil)) {
		t.Fatal("failed write changed project settings")
	}
	saved, err := requestCoordinationSettings(t, g, request)
	if err != nil || !proto.Equal(saved.GetNewThreads(), preference) || !saved.GetManual() || !proto.Equal(before.Effective, saved.Effective) {
		t.Fatalf("saved %#v: %v", saved, err)
	}
	if !proto.Equal(saved, reloadCoordinationPolicies(t, g).coordinationSettings(project, env.mainID)) {
		t.Fatal("new thread preferences changed on restart")
	}
	request.NewThreads = &clefpb.ThreadPreference{}
	_, err = requestCoordinationSettings(t, g, request)
	var conflict *RemoteRPCError
	if !errors.As(err, &conflict) || conflict.Reason != "COORDINATION_REVISION_CHANGED" {
		t.Fatalf("stale reset: %v", err)
	}
	request.ExpectedRevision = saved.Revision
	reset, err := requestCoordinationSettings(t, g, request)
	if err != nil || reset.GetNewThreads() != nil || reset.Revision == saved.Revision || !reset.GetManual() || !proto.Equal(reset.Effective, saved.Effective) {
		t.Fatalf("reset %#v: %v", reset, err)
	}
}

func TestCoordinationThreadPreferenceBoundary(t *testing.T) {
	env := newWaveTestEnv(t)
	g, project := env.gw, env.project.Id
	before := settingsFixture(t, g, project, nil)
	valid := &clefpb.ThreadPreference{ToolId: "codex", Model: "auto"}
	for _, in := range []*clefpb.CoordinationSettingsRequest{
		{NewThreads: valid},
		{ProjectId: project, NewThreads: valid, Manual: new(false)},
		{ProjectId: project, NewThreads: valid, InheritMode: true},
		{ProjectId: project, NewThreads: valid, Overrides: &clefpb.CoordinationLimits{}},
		{ProjectId: project, NewThreads: &clefpb.ThreadPreference{ToolId: "unsupported", Model: "auto"}},
		{ProjectId: project, NewThreads: &clefpb.ThreadPreference{ToolId: "codex"}},
		{ProjectId: project, NewThreads: &clefpb.ThreadPreference{Effort: "high"}},
		{ProjectId: project, NewThreads: &clefpb.ThreadPreference{ToolId: "claude", Model: "--help"}},
		{ProjectId: project, NewThreads: &clefpb.ThreadPreference{ToolId: "agy", Model: "auto", Effort: "a b"}},
	} {
		in.ExpectedRevision = settingsFixture(t, g, in.ProjectId, nil).Revision
		if _, err := requestCoordinationSettings(t, g, in); err == nil {
			t.Fatalf("accepted %v", in)
		}
	}
	if !proto.Equal(before, settingsFixture(t, g, project, nil)) {
		t.Fatal("malformed settings changed the project")
	}
}

func TestCoordinationThreadPreferenceDispatch(t *testing.T) {
	env := newWaveTestEnv(t)
	g, project := env.gw, env.project.Id
	before := settingsFixture(t, g, project, nil)
	preference := &clefpb.ThreadPreference{ToolId: "claude", Model: "compact", Effort: "high"}
	_, err := requestCoordinationSettings(t, g, &clefpb.CoordinationSettingsRequest{ProjectId: project, ExpectedRevision: before.Revision, NewThreads: preference})
	if err != nil {
		t.Fatal(err)
	}
	cli, model, effort, _, err := g.resolveDispatchTarget(project, env.mainID, orchestration.Assignment{})
	if err != nil || cli != "claude" || model != "compact" || effort != "high" {
		t.Fatalf("automatic %q %q %q %v", cli, model, effort, err)
	}
	for _, a := range []orchestration.Assignment{{CLI: "agy"}, {ThreadID: "existing"}, {Approved: true}, {Model: "explicit"}} {
		got, m, e := a.NewThreadBase(preference, "claude", "original", "low")
		if got != "claude" || m != "original" || e != "low" {
			t.Fatalf("overrode %+v", a)
		}
	}
	pinned := orchestration.Assignment{Approved: true, Model: "reviewed", Effort: "low"}
	_, model, effort, _, err = g.resolveDispatchTarget(project, env.mainID, pinned)
	if err != nil || model != "reviewed" || effort != "low" {
		t.Fatalf("reviewed selection changed: %q %q %v", model, effort, err)
	}
	_, model, effort, _, err = g.resolveDispatchTarget("different", env.mainID, orchestration.Assignment{})
	if err != nil || model == "compact" || effort == "high" {
		t.Fatalf("project settings leaked: %q %q %v", model, effort, err)
	}
}
