package retirement

import "testing"

func TestProtectedPIDSetAndDescendantPartition(t *testing.T) {
	ppidMap := map[int]int{
		500: 400,
		400: 300,
		300: 1,
	}
	protected := buildProtectedPIDSet(600, 500, func(pid int) (int, bool) {
		p, ok := ppidMap[pid]
		return p, ok
	})
	for _, want := range []int{600, 500, 400, 300} {
		if !protected[want] {
			t.Fatalf("expected ancestor pid %d in protected set: %+v", want, protected)
		}
	}
	if protected[1] || protected[700] {
		t.Fatalf("unexpected entries in protected set: %+v", protected)
	}

	entries := Parse("700 600 700 S\n701 700 700 S\n702 701 702 S\n400 300 400 S\n")
	desc, rootPGID := collectDescendantPIDs(700, entries)
	if rootPGID != 700 {
		t.Fatalf("expected rootPGID=700, got %d", rootPGID)
	}
	safe, skipped := partitionRetirementTargets(append(desc, 500, 600), protected)
	if len(safe) != 3 || safe[0] != 700 || safe[1] != 701 || safe[2] != 702 {
		t.Fatalf("unexpected safe targets: %v", safe)
	}
	if len(skipped) != 2 || skipped[0] != 500 || skipped[1] != 600 {
		t.Fatalf("unexpected skipped targets: %v", skipped)
	}
}
