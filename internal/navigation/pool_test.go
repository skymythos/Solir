package navigation

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"testing/synctest"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type pausedStartup struct {
	sandbox.Driver
	starts  atomic.Int32
	entered chan struct{}
	proceed chan struct{}
}

func (d *pausedStartup) Prepare(ctx context.Context, _ sandbox.ExecSpec) (*sandbox.PreparedCmd, error) {
	if d.starts.Add(1) == 1 {
		close(d.entered)
		select {
		case <-d.proceed:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return nil, sandbox.ErrOfflineUnavailable
}

func TestCancelledNavigationPreservesQueuedRequest(t *testing.T) {
	root, home := t.TempDir(), t.TempDir()
	path := filepath.Join(t.TempDir(), "clangd")
	if err := os.WriteFile(path, []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	server, err := Register("cpp", path, home)
	if err != nil {
		t.Fatal(err)
	}
	query := Request{Root: root, Path: "source.cpp", Action: "definition"}
	writeTestFile(t, filepath.Join(root, query.Path), "int value;")
	synctest.Test(t, func(t *testing.T) {
		driver := &pausedStartup{entered: make(chan struct{}), proceed: make(chan struct{})}
		pool := NewPool(t.Context(), driver, home)
		defer pool.Stop("")
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		run := func(ctx context.Context) <-chan error {
			done := make(chan error, 1)
			go func() {
				_, err := pool.Run(ctx, server, query)
				done <- err
			}()
			return done
		}
		first := run(ctx)
		select {
		case <-driver.entered:
		case err := <-first:
			t.Fatalf("startup failed: %v", err)
		}
		second := run(t.Context())
		synctest.Wait()
		cancel()
		close(driver.proceed)
		if err := <-first; !errors.Is(err, context.Canceled) {
			t.Fatalf("cancelled request: %v", err)
		}
		if err := <-second; !errors.Is(err, sandbox.ErrOfflineUnavailable) || driver.starts.Load() != 2 {
			t.Fatalf("queued request lost its turn: %v", err)
		}
		if pool.Active(server.Key) {
			t.Fatal("failed launch kept a worker alive")
		}
	})
}
