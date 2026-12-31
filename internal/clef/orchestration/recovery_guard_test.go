package orchestration

import (
	"context"
	"errors"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func TestAbandonRequiresMatchingWaveAndSlot(t *testing.T) {
	store, ledger := New(), NewLedger()
	wave := &Wave{
		ProjectID: "project", ParentSessionID: "parent", WaveID: "wave", Starts: 1,
		Slots: []Slot{{Key: "slot"}}, Completed: []Summary{{ThreadID: "done"}},
		Limits: Limits{Waves: 1},
	}
	ledger.ActiveWaves[wave.WaveID] = wave
	for _, stale := range []Reservation{
		{Project: "project", Parent: "parent", Wave: "missing", Key: "slot"},
		{Project: "project", Parent: "other", Wave: "wave", Key: "slot"},
		{Project: "project", Parent: "parent", Wave: "wave", Key: "missing"},
	} {
		key, err := store.Abandon(&ledger, stale, "", 1)
		if !errors.Is(err, ErrUnchanged) || key != "" || wave.Starts != 1 || len(wave.Slots) != 1 || len(ledger.Pending) != 0 {
			t.Fatalf("stale reservation changed the wave: %v %v", stale, err)
		}
	}
	key, err := store.Abandon(&ledger, Reservation{Project: "project", Parent: "parent", Wave: "wave", Key: "slot"}, "", 1)
	if err != nil || len(ledger.ActiveWaves) != 0 || ledger.Wake("parent", key) == nil {
		t.Fatalf("remaining result was not queued: %q %v", key, err)
	}
}

func TestRepairRequiresCurrentWake(t *testing.T) {
	ledger := NewLedger()
	w := Wake{ID: "wake", ProjectID: "project", ParentSessionID: "parent", Stage: WakeClaimed, RepairLimit: 1,
		Summaries: []Summary{{ThreadID: "child", RunID: "source"}}}
	slot := Slot{Key: "source", ThreadID: "child", RunID: "repair"}
	latest := &clefpb.TurnEvent{RunId: "source", Status: sessionlog.RunDone}
	limits := Limits{Repairs: 1, Concurrency: 1}
	if used, err := ledger.ReserveRepair(w, slot, latest, limits); err == nil || used != 0 || ledger.HasTarget("child") {
		t.Fatal("missing wake reserved a repair")
	}
	ledger.Pending["parent"] = []Wake{w}
	if used, err := ledger.ReserveRepair(w, slot, latest, limits); err != nil || used != 1 || !ledger.HasTarget("child") {
		t.Fatalf("claimed wake did not reserve the repair: %d %v", used, err)
	}
}

func TestRestoreUnacceptedRequiresParentSnapshot(t *testing.T) {
	log, err := sessionlog.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := log.Close(); err != nil {
			t.Error(err)
		}
	})
	for _, status := range []string{sessionlog.RunAccepted, sessionlog.RunRunning, sessionlog.RunDone} {
		fact := &sessionlog.RunFact{ID: "suggest", Status: status}
		if _, _, err := log.Append(sessionlog.AppendInput{SessionID: "main", Type: "run." + status, Run: fact}); err != nil {
			t.Fatal(err)
		}
	}
	store := New()
	item := proposal(t, store, "edit")
	item.RunId, item.Status = "batch", clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
	store.subagents["edit"] = item
	wave := &Wave{Approved: true, Starts: 1, Slots: []Slot{{Key: "edit", Write: true}}, WaveID: "batch",
		ParentRunID: "batch", ParentSessionID: "main", ParentRevision: "revision"}
	changes := &ActivityChanges{}
	store.RestoreUnaccepted(changes, wave, nil, log)
	if len(changes.updates) != 0 {
		t.Fatal("missing parent reopened an interrupted proposal")
	}
	store.RestoreUnaccepted(changes, wave, &clefpb.Session{Id: "main", Revision: "revision"}, log)
	if changes.updates["edit"].after.GetStatus() != pending {
		t.Fatal("matching parent did not reopen an unaccepted proposal")
	}
}

func TestSubagentRejectsLateCompletion(t *testing.T) {
	store := New()
	update := &clefpb.SubagentActivity{Id: "child", ChildSessionId: "child", RunId: "current", Status: running}
	if got := store.UpsertSubagent(update); got.GetRunId() != "current" {
		t.Fatal("first run not recorded")
	}
	update.RunId, update.Status = "previous", done
	if got := store.UpsertSubagent(update); got.GetStatus() != running || got.GetRunId() != "current" {
		t.Fatal("stale completion replaced current run")
	}
}

func TestResolutionRequiresCurrentParticipants(t *testing.T) {
	project := &clefpb.Project{Id: "project", MainSessionId: "main"}
	main := &clefpb.Session{Id: "main", ProjectId: "project"}
	child := &clefpb.Session{Id: "child", ProjectId: "project", ParentSessionId: "main"}
	in := &clefpb.ResolveThreadRequest{ProjectId: "project", ParentSessionId: "main", SessionId: "child", Resolved: true}
	if ResolveThread(nil, main, child, nil, in) == nil || ResolveThread(project, nil, child, nil, in) == nil ||
		ResolveThread(project, main, nil, nil, in) == nil || ResolveThread(project, main, child, nil, nil) == nil || child.ThreadResolution != nil {
		t.Fatal("incomplete scope resolved a thread")
	}
	if err := ResolveThread(project, main, child, nil, in); err != nil || child.ThreadResolution.GetVersion() != 1 {
		t.Fatalf("valid idle thread was not resolved: %v", err)
	}
}

func TestWorkspaceRequiresPresentOwnerAndParent(t *testing.T) {
	project := &clefpb.Project{Id: "project", MainSessionId: "main"}
	main := &clefpb.Session{Id: "main", ProjectId: "project"}
	child := &clefpb.Session{Id: "child", ProjectId: "project", WorkspaceId: "main", ParentSessionId: "parent"}
	sessions := map[string]*clefpb.Session{}
	if CheckWorkspaceRoot(sessions, child, project) == nil {
		t.Fatal("missing workspace owner accepted")
	}
	sessions["main"] = main
	if CheckWorkspaceRoot(sessions, child, project) == nil {
		t.Fatal("missing parent accepted")
	}
	sessions["parent"] = &clefpb.Session{Id: "parent", ProjectId: "project", WorkspaceId: "main"}
	if err := CheckWorkspaceRoot(sessions, child, project); err != nil {
		t.Fatal(err)
	}
	runGit := func(context.Context, string, ...string) (string, error) {
		t.Fatal("git invoked for a missing project")
		return "", nil
	}
	if CheckWorkspaceRoot(sessions, child, nil) == nil || PrepareWorkspace(t.Context(), runGit, nil, child) == nil || child.WorktreeMode != "" {
		t.Fatal("missing project accepted a workspace link")
	}
	isolated := func(string, string) (string, error) {
		t.Fatal("isolated workspace resolved for a missing project")
		return "", nil
	}
	if dir, err := ResolveWorkspaceRoot(nil, main, main, isolated); err == nil || dir != "" {
		t.Fatal("missing project resolved a directory")
	}
	sessions["other"] = nil
	if CheckWorkspaceName(sessions, child) == nil {
		t.Fatal("incomplete session inventory accepted a branch")
	}
}
