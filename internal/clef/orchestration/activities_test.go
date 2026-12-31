package orchestration

import (
	"errors"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

const (
	pending = clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING
	running = clefpb.SubagentStatus_SUBAGENT_STATUS_RUNNING
	done    = clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED
)

func proposal(t *testing.T, s *Store, id string) *clefpb.SubagentActivity {
	t.Helper()
	item, err := s.AddProposal(&clefpb.SubagentActivity{
		Id: id, ParentSessionId: "main", RunId: "suggest", Status: pending,
		Proposal: &clefpb.ThreadProposal{RequestRunId: "suggest", UseWorktree: true},
	}, 2)
	if err != nil {
		t.Fatal(err)
	}
	return item
}

func TestStartComparisonAndRollback(t *testing.T) {
	s := New()
	items := []*clefpb.SubagentActivity{proposal(t, s, "one"), proposal(t, s, "two")}
	snapshot := s.ExportSubagents()
	disk := errors.New("write failed")
	save := func() error {
		for _, item := range snapshot["main"] {
			if item.RunId != "start" || item.Status != running {
				t.Fatal("incomplete snapshot", item)
			}
		}
		return disk
	}
	if err := s.CommitActivities(StartProposals("start", items), snapshot, save); !errors.Is(err, disk) {
		t.Fatal(err)
	}
	for _, item := range items {
		if !proto.Equal(s.Proposal(item.Id), item) {
			t.Fatal("failed start escaped", item.Id)
		}
	}
	if err := s.CommitActivities(StartProposals("winner", items[:1]), s.ExportSubagents(), func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if err := s.CommitActivities(StartProposals("late", items), s.ExportSubagents(), func() error {
		t.Fatal("stale batch persisted")
		return nil
	}); err == nil || s.Proposal("two").Status != pending || s.Proposal("one").RunId != "winner" {
		t.Fatal("stale start consumed its uncontested suggestion")
	}
}

func repairFixture(t *testing.T, s *Store) Wake {
	t.Helper()
	items := []*clefpb.SubagentActivity{proposal(t, s, "edit")}
	if err := s.CommitActivities(StartProposals("start", items), s.ExportSubagents(), func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	s.FinishProposal("edit", "start", "child", "a", nil)
	return Wake{ProjectID: "project", ParentSessionID: "main", WaveID: "start", Approved: true, Stage: WakeClaimed,
		Summaries: []Summary{{ThreadID: "child", RunID: "a", Status: sessionlog.RunDone, ExpectsChanges: true}},
		Repair:    &Slot{ThreadID: "child", RunID: "b", Key: "a", Write: true}, RepairsUsed: 1}
}

func TestRepairAndSourceCommitTogether(t *testing.T) {
	s := New()
	w := repairFixture(t, s)
	before := s.UpsertSubagent(&clefpb.SubagentActivity{Id: "child", ChildSessionId: "child", ParentSessionId: "main", RunId: "b", Status: running})
	after := proto.CloneOf(before)
	after.Status = done
	after.ChangedFiles = []string{"main.go"}
	c := &ActivityChanges{}
	summary := Summary{ThreadID: "child", RunID: "b", ExpectsChanges: true, Status: sessionlog.RunDone, ChangedFiles: after.ChangedFiles}
	if err := s.StageRepair(c, w, "a", summary, after); err != nil {
		t.Fatal(err)
	}
	snapshot := s.ExportSubagents()
	disk := errors.New("write failed")
	if err := s.CommitActivities(c, snapshot, func() error { return disk }); !errors.Is(err, disk) {
		t.Fatal(err)
	}
	if !proto.Equal(s.Proposal("child"), before) || s.Proposal("edit").Proposal.ChildRunId != "a" {
		t.Fatal("half of a repair became visible")
	}
	restarted := New()
	restarted.ImportSubagents(snapshot)
	if restarted.Proposal("edit").Proposal.ChildRunId != "b" || restarted.Proposal("child").Status != done {
		t.Fatal("incomplete repair snapshot")
	}
	if err := s.CommitActivities(c, s.ExportSubagents(), func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if s.Proposal("edit").Proposal.ChildRunId != "b" || s.Proposal("child").Status != done {
		t.Fatal("incomplete published repair")
	}
	if err := s.StageRepair(&ActivityChanges{}, w, "a", summary, after); err == nil {
		t.Fatal("a stale repair rebound its source")
	}
}

func TestRecoverRepairRequiresReceiptAndMatchingSource(t *testing.T) {
	for _, receipt := range []string{Unknown, sessionlog.RunDone, sessionlog.RunFailed} {
		s := New()
		w := repairFixture(t, s)
		child := &clefpb.Session{Id: "child", ParentSessionId: "main", ProjectId: "project"}
		s.UpsertSubagent(&clefpb.SubagentActivity{Id: "child", ChildSessionId: "child", ParentSessionId: "main", RunId: "a", Status: done})
		summary := w.RecoverChild(*w.Repair, child, receipt)
		changes := &ActivityChanges{}
		s.StageRecovery(changes, w, summary, child, "b")
		if err := s.CommitActivities(changes, s.ExportSubagents(), func() error { return nil }); err != nil {
			t.Fatal(err)
		}
		want := "b"
		if receipt == Unknown {
			want = "a"
		}
		if s.Proposal("child").RunId != want || s.Proposal("edit").Proposal.ChildRunId != want || w.Inspection().StopRequired != (receipt == Unknown) {
			t.Fatalf("receipt %s: %v, %v", receipt, s.Proposal("child"), s.Proposal("edit"))
		}
		if receipt == sessionlog.RunDone && (!s.Proposal("child").NeedsInspection || s.Proposal("child").EmptyDelivery || s.Proposal("child").Status == done) {
			t.Fatal("promoted an unobserved file list")
		}
	}
}

func TestMissingManifestNeverAuthorizesRetry(t *testing.T) {
	current := &clefpb.TurnEvent{Status: sessionlog.RunDone}
	for _, complete := range []bool{false, true} {
		status, detail, inspect := DeliveryStatus(current, nil, true, complete, false)
		result := Summary{ExpectsChanges: true, Status: status, Error: detail, NeedsInspection: inspect}
		if result.ExecutionUnknown() || result.IsEmptyDelivery() != complete || result.NeedsInspection == complete {
			t.Fatal(result)
		}
	}
}

func TestDispatchRechecksReducedLimits(t *testing.T) {
	state := NewLedger()
	limits := Defaults(DefaultConcurrency, DefaultWaves)
	w := &Wave{ProjectID: "project", Approved: true, Starts: 2, Limits: limits}
	if !state.DispatchAllowed("project", w, limits) {
		t.Fatal("valid start rejected")
	}
	for _, lower := range []*clefpb.CoordinationLimits{{Suggestions: new(uint32(1))}, {Starts: new(uint32(1))}, {Concurrency: new(uint32(1))}} {
		if state.DispatchAllowed("project", w, limits.With(lower)) {
			t.Fatal("stale grant", lower)
		}
	}
}
