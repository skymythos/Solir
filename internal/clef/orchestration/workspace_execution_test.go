package orchestration

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
)

func TestWorkspaceWriterOwnership(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := new(WorkspaceWriters)
		release, err := g.lockWorkspace(t.Context(), "original")
		if err != nil {
			t.Fatal(err)
		}
		other, err := g.lockWorkspace(t.Context(), "isolated")
		if err != nil {
			t.Fatal(err)
		}
		other()
		results := make(chan error, 1)
		wait := func(ctx context.Context) {
			next, err := g.lockWorkspace(ctx, "original")
			if next != nil {
				next()
			}
			results <- err
		}
		ctx, cancel := context.WithCancel(t.Context())
		go wait(ctx)
		synctest.Wait()
		cancel()
		if err := <-results; !errors.Is(err, context.Canceled) {
			t.Fatalf("cancelled writer entered %v", err)
		}
		go wait(t.Context())
		synctest.Wait()
		if len(results) != 0 {
			t.Fatal("second writer entered while original held")
		}
		release()
		if err := <-results; err != nil {
			t.Fatal(err)
		}
		if g.Busy("original") {
			t.Fatal("completed writer still registered")
		}
	})
}
