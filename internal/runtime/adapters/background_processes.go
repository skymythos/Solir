package adapters

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync/atomic"
)

const (
	processPageSize  = 64
	processPageLimit = 8
)

const (
	ProcessList    = "list"
	ProcessStopAll = "stop-all"
	ProcessStop    = "stop"
)

type BackgroundProcess struct {
	ItemID    string   `json:"itemId"`
	ProcessID string   `json:"processId"`
	Command   string   `json:"command"`
	Cwd       string   `json:"cwd"`
	PID       *int64   `json:"osPid"`
	CPU       *float64 `json:"cpuPercent"`
	MemoryKB  *int64   `json:"rssKb"`
}

type ProcessSnapshot struct {
	Processes []BackgroundProcess
	Revision  string
	Available bool
}
type ProcessAction struct {
	ToolID    string
	SessionID string
	Action    string
	ProcessID string
	Revision  string
}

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
	if owner.thread != w.threads[sid] || w.broken.Load() {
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
	params := map[string]any{"threadId": owner.thread, "limit": processPageSize}
	for range processPageLimit {
		raw, err := w.call(ctx, codexThreadBackgroundTerminalsList, params)
		if err != nil {
			return ProcessSnapshot{}, err
		}
		var page struct {
			Data       []BackgroundProcess
			NextCursor string
		}
		if json.Unmarshal(raw, &page) != nil || page.Data == nil || len(page.Data) > processPageSize {
			return ProcessSnapshot{}, ErrInvalidRequest
		}
		for _, p := range page.Data {
			if p.ProcessID == "" || p.ItemID == "" || seen[p.ProcessID] {
				return ProcessSnapshot{}, ErrInvalidRequest
			}
			seen[p.ProcessID] = true
			rows = append(rows, p)
		}
		if page.NextCursor == "" {
			return processSnapshot(owner, rows), nil
		}
		params["cursor"] = page.NextCursor
	}
	return ProcessSnapshot{}, ErrRPCOverload
}

func processSnapshot(owner processOwner, rows []BackgroundProcess) ProcessSnapshot {
	slices.SortFunc(rows, func(a, b BackgroundProcess) int { return strings.Compare(a.ProcessID, b.ProcessID) })
	identity := fmt.Appendf(nil, "%q/%d", owner.thread, owner.generation)
	for _, p := range rows {
		var pid int64
		if p.PID != nil {
			pid = *p.PID
		}
		identity = fmt.Appendf(identity, "%q/%d", []string{p.ProcessID, p.ItemID, p.Command, p.Cwd}, pid)
	}
	hash := sha256.Sum256(identity)
	return ProcessSnapshot{Available: true, Processes: rows, Revision: hex.EncodeToString(hash[:])}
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
		raw, err := w.call(ctx, codexThreadBackgroundTerminalsTerminate, map[string]string{"threadId": owner.thread, "processId": p.ProcessID})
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
