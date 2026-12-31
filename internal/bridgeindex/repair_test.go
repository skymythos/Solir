package bridgeindex

import "testing"

func TestRepairReservationSurvivesRestart(t *testing.T) {
	home := t.TempDir()
	idx, err := Open(home)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = idx.Close() }()
	const key = "project-pr-commit"
	ready := make(chan struct{})
	results := make(chan error, 2)
	for _, run := range []string{"first", "second"} {
		go func() {
			<-ready
			results <- idx.ReservePRRepair(key, run)
		}()
	}
	close(ready)
	first, second := <-results, <-results
	if (first == nil) == (second == nil) {
		t.Fatalf("expected exactly one reservation, got %v, %v", first, second)
	}
	if err := idx.Close(); err != nil {
		t.Fatal(err)
	}
	restored, err := Open(home)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = restored.Close() }()
	ok, err := restored.PRRepairRecorded(key)
	if err != nil || !ok || restored.ReservePRRepair(key, "third") == nil {
		t.Fatal("replay after restart was not blocked")
	}
	if err := restored.ReservePRRepair("new-commit", "fourth"); err != nil {
		t.Fatal(err)
	}
}
