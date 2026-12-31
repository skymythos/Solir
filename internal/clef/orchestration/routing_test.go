package orchestration

import (
	"maps"
	"testing"
)

func TestCoordinationCompletionCannotSwitchRoles(t *testing.T) {
	for _, write := range []bool{false, true} {
		s := NewLedger()
		slot := Slot{ThreadID: "child", RunID: "turn", Write: write}
		w := &Wave{ProjectID: "p", ParentSessionID: "main", WaveID: "run-1", Slots: []Slot{slot}, Starts: 1}
		s.ActiveWaves[w.WaveID] = w
		summary := Summary{ThreadID: slot.ThreadID, RunID: slot.RunID, ExpectsChanges: !slot.Write}
		id, notify, err := new(Store).Complete(&s, "p", "main", w.WaveID, w.WaveID, summary, 5)
		if err == nil || id != "" || notify || len(w.Slots) != 1 || w.Slots[0] != slot || len(w.Completed) != 0 || len(s.Pending) != 0 {
			t.Fatalf("changed role settled the reservation: %v, %v", w, err)
		}
	}
}

func TestCoordinationDirectReviewTargets(t *testing.T) {
	reader := Summary{ThreadID: "reader"}
	editor := Summary{ThreadID: "editor", ExpectsChanges: true}
	w := Wake{WaveID: "run-a", Reason: WakePolicyAllDone, Summaries: []Summary{reader, editor}}
	if !maps.Equal(w.DirectReviewTargets(), map[string]bool{"reader": false, "editor": true}) {
		t.Fatal("lost a role in direct review")
	}
	w.Summaries = []Summary{reader}
	if w.DirectReviewTargets() != nil {
		t.Fatal("read-only results requested a patch")
	}
	w.Summaries = []Summary{editor}
	w.Approved = true
	if w.DirectReviewTargets() != nil {
		t.Fatal("suggestions bypassed approval evidence")
	}
	w.Approved = false
	w.Reason = WakePolicyEachDone
	if w.DirectReviewTargets() != nil {
		t.Fatal("partial results requested verification")
	}
	w.Reason = WakePolicyAllDone
	w.WaveID = "external"
	if w.DirectReviewTargets() != nil {
		t.Fatal("named batch requested automatic verification")
	}
}
