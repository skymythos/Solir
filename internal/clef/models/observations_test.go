package models

import (
	"fmt"
	"slices"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/plugins/github"
)

func TestDecisionReviewHistory(t *testing.T) {
	var h reviewHistory
	r, c := Request{Scope: "project"}, github.RepairCandidate{EventID: "A", Kind: github.RepairCheck}
	finish := h.ReserveReview(r, c)
	if finish == nil || h.ReserveReview(r, c) != nil {
		t.Fatal("redelivery escaped an in-flight reservation")
	}
	finish(false)
	remember := func(id string) {
		t.Helper()
		event := c
		event.EventID = id
		f := h.ReserveReview(r, event)
		if f == nil {
			t.Fatal("expected a new observation")
		}
		f(true)
	}
	remember("A")
	remember("B")
	before := slices.Clone(h.recent)
	if h.ReserveReview(r, c) != nil || !slices.Equal(before, h.recent) {
		t.Fatal("a previous observation was repeated")
	}
	r.Revision++
	remember("A")
	for i := range decisionHistoryLimit + 3 {
		remember(fmt.Sprint(i))
	}
	if len(h.recent) != decisionHistoryLimit || len(h.inflight) != 0 {
		t.Fatal("review history exceeded its budget")
	}
}

func TestDecisionShadowComparison(t *testing.T) {
	for _, c := range []struct {
		name, predicted   string
		targets           []string
		completed         bool
		compared, matches uint32
	}{
		{"reused", "first", []string{"first"}, true, 1, 1},
		{"different", "first", []string{"second"}, true, 1, 0},
		{"new", "", []string{"new"}, true, 1, 1},
		{"multiple", "", []string{"first", "second"}, true, 1, 1},
		{"direct-answer", "", nil, true, 1, 1},
		{"cancelled", "", nil, false, 0, 0},
		{"interrupted", "first", []string{"first"}, false, 0, 0},
	} {
		t.Run(c.name, func(t *testing.T) {
			var d Executor
			s := &shadowDispatch{predicted: c.predicted, result: &Evidence{}}
			d.comparisons.Store("run", s)
			for _, target := range c.targets {
				d.Dispatched("run", target, target != "new")
			}
			s.closed, s.completed = true, c.completed
			d.Dispatched("run", "late", true)
			s.compare(&d.observations)
			stats := d.Snapshot()
			if len(stats) != 1 || stats[0].Compared != c.compared || stats[0].Matches != c.matches || stats[0].Observations != 1 {
				t.Fatalf("unexpected comparison: %v", stats)
			}
		})
	}
}
