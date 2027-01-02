package adapters

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

func mockProcessList(env agentio.Envelope) {
	var request struct {
		ThreadID string
		Cursor   string
	}
	if err := json.Unmarshal(env.Params, &request); err != nil || request.ThreadID != "thr-100" {
		writeMockLine(agentio.Response{JSONRPC: "2.0", ID: env.ID, Error: &agentio.RPCError{Code: -32000, Message: "unexpected thread"}})
		return
	}
	next := "next"
	id := "p1"
	if request.Cursor != "" {
		next = ""
		id = "p2"
	}
	data := []map[string]any{{"processId": id, "itemId": "item-" + id, "command": "test", "cwd": "/sample", "cpuPercent": 7.1, "osPid": 560, "rssKb": 500}}
	writeMockLine(agentio.Response{JSONRPC: "2.0", ID: env.ID, Result: map[string]any{"data": data, "nextCursor": next}})
}

func mockProcessStop(env agentio.Envelope) {
	var request struct {
		ThreadID  string
		ProcessID string
	}
	ok := json.Unmarshal(env.Params, &request) == nil && request.ThreadID == "thr-100" && (request.ProcessID == "p1" || request.ProcessID == "p2")
	writeMockLine(agentio.Response{JSONRPC: "2.0", ID: env.ID, Result: map[string]bool{"terminated": ok}})
}

func TestBackgroundProcessesOnlyControlReviewedThread(t *testing.T) {
	router := NewRouter(newFakeDriver("codex_appserver"))
	defer func() {
		if err := router.Close(); err != nil {
			t.Error(err)
		}
	}()
	ctx := t.Context()
	_, err := router.RunTurn(ctx, TurnRequest{SessionID: "local", RunID: "run", ToolID: "codex", BinaryPath: "/bin/codex", WorkDir: t.TempDir(), Prompt: "quick:ready", Thread: &ThreadReference{}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	req := ProcessAction{ToolID: "codex", SessionID: "local", Action: "list"}
	first, err := router.BackgroundProcesses(ctx, req)
	if err != nil || !first.Available || len(first.Processes) != 2 || first.Revision == "" {
		t.Fatalf("list: %+v %v", first, err)
	}
	req.Action = "stop"
	req.ProcessID = "p1"
	if _, err = router.BackgroundProcesses(ctx, req); !errors.Is(err, ErrProcessesChanged) {
		t.Fatal("missing revision accepted")
	}
	req.Revision = first.Revision
	if _, err = router.BackgroundProcesses(ctx, req); err != nil {
		t.Fatal(err)
	}
	req.ProcessID = "560"
	if _, err = router.BackgroundProcesses(ctx, req); !errors.Is(err, ErrProcessesChanged) {
		t.Fatal("PID accepted")
	}
	req.Action = "stop-all"
	req.ProcessID = ""
	if _, err = router.BackgroundProcesses(ctx, req); err != nil {
		t.Fatal(err)
	}
	req.SessionID = "other"
	if _, err = router.BackgroundProcesses(ctx, req); !errors.Is(err, ErrProcessesChanged) {
		t.Fatal("other session accepted")
	}
	router.DropSession("local")
	req.SessionID = "local"
	if _, err = router.BackgroundProcesses(ctx, req); !errors.Is(err, ErrProcessesChanged) {
		t.Fatal("released thread accepted")
	}
}

func TestProcessSnapshotIgnoresOnlyTransientMetrics(t *testing.T) {
	owner := processOwner{thread: "thread", generation: 4}
	base := BackgroundProcess{ProcessID: "process", ItemID: "item", Command: "job", Cwd: "dir", PID: new(int64(3))}
	previous := agentio.BuildProcessSnapshot(owner.thread, owner.generation, []BackgroundProcess{base})
	base.CPU = new(15.8)
	base.MemoryKB = new(int64(4096))
	if agentio.BuildProcessSnapshot(owner.thread, owner.generation, []BackgroundProcess{base}).Revision != previous.Revision {
		t.Fatal("metric churn blocked a reviewed stop")
	}
	other := base
	other.ProcessID = "new-process"
	if agentio.BuildProcessSnapshot(owner.thread, owner.generation, []BackgroundProcess{base, other}).Revision == previous.Revision {
		t.Fatal("new process inherited a stop-all")
	}
	base.PID = new(int64(4))
	if agentio.BuildProcessSnapshot(owner.thread, owner.generation, []BackgroundProcess{base}).Revision == previous.Revision {
		t.Fatal("process id reused")
	}
	owner.generation++
	if agentio.BuildProcessSnapshot(owner.thread, owner.generation, previous.Processes).Revision == previous.Revision {
		t.Fatal("new owner inherited a stop")
	}
}
