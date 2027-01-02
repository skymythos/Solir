package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

const (
	ProcessList    = "list"
	ProcessStopAll = "stop-all"
	ProcessStop    = "stop"
)

type BackgroundProcess = agentio.BackgroundProcess
type ProcessSnapshot = agentio.ProcessSnapshot
type ProcessAction = agentio.ProcessAction

type processOwner struct {
	account        string
	thread         string
	generation     uint64
	predictionOnly bool
}

var processGeneration atomic.Uint64
var ErrProcessesChanged = errors.New("the background process list changed")

type BackgroundProcessProvider interface {
	BackgroundProcesses(context.Context, ProcessAction) (ProcessSnapshot, error)
}

func (r *Router) BackgroundProcesses(ctx context.Context, in ProcessAction) (ProcessSnapshot, error) {
	if r.isClosed() {
		return ProcessSnapshot{}, ErrAdapterClosed
	}
	adapter, found := r.adapterForTool(in.ToolID)
	if !found || adapter.Capabilities().BackgroundProcesses != Native {
		return unavailableProcesses(in)
	}
	target, ok := adapter.(BackgroundProcessProvider)
	if !ok {
		return unavailableProcesses(in)
	}
	return target.BackgroundProcesses(ctx, in)
}

func unavailableProcesses(in ProcessAction) (ProcessSnapshot, error) {
	if in.Action != ProcessList {
		return ProcessSnapshot{}, ErrProcessesChanged
	}
	return ProcessSnapshot{}, nil
}

func (w *codexWorker) processOwner(sid string) processOwner {
	owner := w.threadOwner(sid)
	if owner.predictionOnly {
		return processOwner{}
	}
	return owner
}

func (w *codexWorker) threadOwner(sid string) processOwner {
	w.stateMu.Lock()
	defer w.stateMu.Unlock()
	owner := w.owners[sid]
	if owner.thread != w.threads[sid] || w.Broken() {
		return processOwner{}
	}
	return owner
}

func (w *codexWorker) rememberOwner(parsed *parsedTurnRequest, thread, account string) {
	if w.owners == nil {
		w.owners = make(map[string]processOwner)
	}
	delete(w.owners, parsed.sessionID)
	if account == "" {
		return
	}
	w.owners[parsed.sessionID] = processOwner{thread: thread, account: account, generation: processGeneration.Add(1), predictionOnly: parsed.thread == nil}
}

func (a *CodexAppServerAdapter) BackgroundProcesses(ctx context.Context, in ProcessAction) (ProcessSnapshot, error) {
	w, thread := a.lookupThreadWorker(in.SessionID)
	if w == nil {
		return unavailableProcesses(in)
	}
	owner := w.processOwner(in.SessionID)
	if owner.account == "" || owner.thread != thread {
		return unavailableProcesses(in)
	}
	w.processMu.Lock()
	defer w.processMu.Unlock()
	if w.accountBinding(ctx) != owner.account || w.processOwner(in.SessionID) != owner {
		return unavailableProcesses(in)
	}
	current, err := w.listProcesses(ctx, owner)
	if err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "method not found") {
			return unavailableProcesses(in)
		}
		return ProcessSnapshot{}, err
	}
	if w.processOwner(in.SessionID) != owner {
		return ProcessSnapshot{}, ErrProcessesChanged
	}
	if in.Action == ProcessList {
		return current, nil
	}
	if in.Revision != current.Revision {
		return ProcessSnapshot{}, ErrProcessesChanged
	}
	if err := w.stopProcesses(ctx, owner, current.Processes, in); err != nil {
		return ProcessSnapshot{}, err
	}
	return w.listProcesses(ctx, owner)
}

func (w *codexWorker) listProcesses(ctx context.Context, owner processOwner) (ProcessSnapshot, error) {
	rows := make([]BackgroundProcess, 0)
	seen := make(map[string]bool)
	params := map[string]any{"threadId": owner.thread, "limit": agentio.ProcessPageSize}
	for range agentio.ProcessPageLimit {
		raw, err := w.Call(ctx, codexThreadBackgroundTerminalsList, params)
		if err != nil {
			return ProcessSnapshot{}, err
		}
		data, next, err := agentio.DecodeProcessPage(raw, seen)
		if err != nil {
			return ProcessSnapshot{}, ErrInvalidRequest
		}
		rows = append(rows, data...)
		if next == "" {
			return agentio.BuildProcessSnapshot(owner.thread, owner.generation, rows), nil
		}
		params["cursor"] = next
	}
	return ProcessSnapshot{}, ErrRPCOverload
}

func (w *codexWorker) stopProcesses(ctx context.Context, owner processOwner, rows []BackgroundProcess, in ProcessAction) error {
	stopped := false
	for _, p := range rows {
		if in.Action != ProcessStopAll && (in.Action != ProcessStop || in.ProcessID != p.ProcessID) {
			continue
		}
		if w.processOwner(in.SessionID) != owner {
			return ErrProcessesChanged
		}
		raw, err := w.Call(ctx, codexThreadBackgroundTerminalsTerminate, map[string]string{"threadId": owner.thread, "processId": p.ProcessID})
		if err != nil {
			return err
		}
		var result struct{ Terminated bool }
		if json.Unmarshal(raw, &result) != nil || !result.Terminated {
			return ErrProcessesChanged
		}
		stopped = true
	}
	if !stopped {
		return ErrProcessesChanged
	}
	return nil
}
