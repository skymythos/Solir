package adapters

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"sort"
	"sync"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func TestHelperCodexPoolWorker(t *testing.T) {
	if os.Getenv("SOLIR_CODEX_POOL_HELPER") != "1" {
		return
	}
	scanner := bufio.NewScanner(os.Stdin)
	threadCWDs := make(map[string]string)
	nextID := 0
	for scanner.Scan() {
		var env agentio.Envelope
		if json.Unmarshal(scanner.Bytes(), &env) != nil || env.Method == "" {
			continue
		}
		handlePoolMockMethod(env, threadCWDs, &nextID)
	}
}

func handlePoolMockMethod(env agentio.Envelope, threadCWDs map[string]string, nextID *int) {
	switch env.Method {
	case "initialize":
		writeMockLine(agentio.Response{ID: env.ID, Result: map[string]any{"userAgent": "mock"}})
	case "thread/start":
		var p codexThreadStartParams
		if json.Unmarshal(env.Params, &p) != nil {
			os.Exit(2)
		}
		*nextID++
		id := fmt.Sprintf("thr-%d", *nextID)
		threadCWDs[id] = p.Cwd
		writeMockLine(agentio.Response{ID: env.ID, Result: map[string]any{"thread": map[string]string{"id": id}}})
	case "turn/start":
		var p codexTurnStartParams
		if json.Unmarshal(env.Params, &p) != nil {
			os.Exit(3)
		}
		turnID := "trn-" + p.ThreadID
		writeMockLine(agentio.Response{ID: env.ID, Result: map[string]any{"turn": map[string]string{"id": turnID}}})
		writeMockLine(agentio.Notification{Method: "item/agentMessage/delta", Params: map[string]any{
			"threadId": p.ThreadID, "turnId": turnID, "itemId": "msg-" + p.ThreadID, "delta": threadCWDs[p.ThreadID],
		}})
		writeMockLine(agentio.Notification{Method: "turn/completed", Params: map[string]any{
			"threadId": p.ThreadID, "turn": map[string]string{"id": turnID, "status": "completed"},
		}})
	}
}

type poolFakeDriver struct {
	mu          sync.Mutex
	specs       []sandbox.ExecSpec
	prepareGate <-chan struct{}
	entered     chan struct{}
}

func (d *poolFakeDriver) Prepare(ctx context.Context, spec sandbox.ExecSpec) (*sandbox.PreparedCmd, error) {
	d.mu.Lock()
	d.specs = append(d.specs, spec)
	gate := d.prepareGate
	entered := d.entered
	d.mu.Unlock()

	if entered != nil {
		select {
		case entered <- struct{}{}:
		default:
		}
	}
	if gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestHelperCodexPoolWorker$")
	cmd.Env = append(append([]string(nil), os.Environ()...), "SOLIR_CODEX_POOL_HELPER=1")
	return &sandbox.PreparedCmd{Cmd: cmd, Cleanup: func() {}}, nil
}

func (d *poolFakeDriver) count() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.specs)
}

func TestCodexPoolSingleflightReadOnlyTurns(t *testing.T) {
	gate := make(chan struct{})
	entered := make(chan struct{}, 1)
	drv := &poolFakeDriver{prepareGate: gate, entered: entered}
	adapter := NewCodexAppServerAdapter(drv)
	defer func() {
		if err := adapter.Close(); err != nil {
			t.Errorf("close: %v", err)
		}
	}()

	scopeDir := t.TempDir()
	const workers = 4
	results := make([]string, workers)
	errs := make([]error, workers)
	var wg sync.WaitGroup
	wg.Add(workers)
	for i := range workers {
		go func(idx int) {
			defer wg.Done()
			res, err := adapter.RunTurn(t.Context(), TurnRequest{
				SessionID:          fmt.Sprintf("sess-%d", idx),
				RunID:              fmt.Sprintf("run-%d", idx),
				ToolID:             "codex",
				BinaryPath:         "/bin/codex",
				WorkDir:            scopeDir,
				WorkerScopeDir:     scopeDir,
				WorkerIsolationKey: "proj-1-ro",
				ReadOnly:           true,
				Prompt:             "inspect",
				ExecSpecBase: agentio.Spec{
					SessionID:       "project-ro-proj-1",
					ReadOnlyWorkDir: true,
				},
			}, nil)
			results[idx] = res.Text
			errs[idx] = err
		}(i)
	}
	<-entered
	close(gate)
	wg.Wait()

	if drv.count() != 1 {
		t.Fatalf("expected 1 coalesced worker spawn, got %d", drv.count())
	}
	spec := drv.specs[0]
	if spec.WorkDir != scopeDir || spec.SessionID != "project-ro-proj-1" || !spec.ReadOnlyWorkDir {
		t.Fatalf("unexpected worker Spec: %+v", spec)
	}
	sort.Strings(results)
	for i := range workers {
		if errs[i] != nil {
			t.Fatalf("turn %d failed: %v", i, errs[i])
		}
		if results[i] != scopeDir {
			t.Fatalf("turn %d cwd = %q, want %q", i, results[i], scopeDir)
		}
	}
}

func TestCodexPoolEphemeralCoordinatorRetiresWithoutEvictingWarmWorker(t *testing.T) {
	drv := &poolFakeDriver{}
	adapter := NewCodexAppServerAdapter(drv)
	defer func() {
		if err := adapter.Close(); err != nil {
			t.Errorf("close: %v", err)
		}
	}()

	scopeDir := t.TempDir()
	_, err := adapter.RunTurn(t.Context(), TurnRequest{
		SessionID:          "sess-warm",
		RunID:              "run-warm",
		ToolID:             "codex",
		BinaryPath:         "/bin/codex",
		WorkDir:            scopeDir,
		WorkerScopeDir:     scopeDir,
		WorkerIsolationKey: "proj-ro",
		ReadOnly:           true,
		Prompt:             "warm",
		ExecSpecBase:       agentio.Spec{SessionID: "project-ro-proj-1", ReadOnlyWorkDir: true},
	}, nil)
	if err != nil {
		t.Fatalf("warm turn failed: %v", err)
	}
	_, err = adapter.RunTurn(t.Context(), TurnRequest{
		SessionID:          "sess-coord",
		RunID:              "run-coord",
		ToolID:             "codex",
		BinaryPath:         "/bin/codex",
		WorkDir:            scopeDir,
		WorkerIsolationKey: "proj-coord-1",
		EphemeralWorker:    true,
		ReadOnly:           true,
		Prompt:             "dispatch",
		ExecSpecBase:       agentio.Spec{ReadOnlyWorkDir: true},
	}, nil)
	if err != nil {
		t.Fatalf("coord turn failed: %v", err)
	}
	if drv.count() != 2 {
		t.Fatalf("expected 2 spawns, got %d", drv.count())
	}
	adapter.mu.Lock()
	remaining := len(adapter.workers)
	adapter.mu.Unlock()
	if remaining != 1 {
		t.Fatalf("expected ephemeral coordinator retired and warm worker kept, remaining=%d", remaining)
	}
	if !adapter.HasThread("sess-warm") || adapter.HasThread("sess-coord") {
		t.Fatalf("expected warm thread retained and coord thread retired")
	}
}

func TestCodexPoolLRUCapAndRetireIdleKeepActiveWorkers(t *testing.T) {
	drv := &poolFakeDriver{}
	adapter := NewCodexAppServerAdapter(drv)
	adapter.maxIdle = 2
	defer func() {
		if err := adapter.Close(); err != nil {
			t.Errorf("close: %v", err)
		}
	}()

	for _, id := range []string{"p1", "p2", "p3"} {
		_, err := adapter.RunTurn(t.Context(), TurnRequest{
			SessionID:          "sess-" + id,
			RunID:              "run-" + id,
			ToolID:             "codex",
			BinaryPath:         "/bin/codex",
			WorkDir:            t.TempDir(),
			WorkerIsolationKey: id,
			Prompt:             "hi",
		}, nil)
		if err != nil {
			t.Fatalf("turn %s failed: %v", id, err)
		}
	}
	adapter.mu.Lock()
	idleCount := len(adapter.workers)
	adapter.mu.Unlock()
	if idleCount != 2 {
		t.Fatalf("expected LRU maxIdle=2 cap, got %d", idleCount)
	}
	if adapter.HasThread("sess-p1") || !adapter.HasThread("sess-p2") || !adapter.HasThread("sess-p3") {
		t.Fatalf("expected oldest idle worker p1 evicted")
	}

	adapter.mu.Lock()
	var active *codexWorker
	for _, w := range adapter.workers {
		if w.key.isolationKey == "p2" {
			active = w
			w.activeTurns.Add(1)
		}
	}
	adapter.mu.Unlock()
	if active == nil {
		t.Fatal("expected p2 worker present")
	}

	retired := adapter.RetireIdle(0)
	if retired != 1 {
		t.Fatalf("expected 1 idle worker retired, got %d", retired)
	}
	adapter.mu.Lock()
	left := len(adapter.workers)
	adapter.mu.Unlock()
	if left != 1 {
		t.Fatalf("expected active worker kept, left=%d", left)
	}
	adapter.releaseWorkerTurn(active, false)
	if adapter.RetireIdle(0) != 1 {
		t.Fatalf("expected released worker retired")
	}
}
