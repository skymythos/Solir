package connector

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	jobRunning   = "running"
	jobCanceled  = "canceled"
	jobFailed    = "failed"
	jobSucceeded = "succeeded"
)

const maxJobTailBytes = 32 * 1024

type trackedJob struct {
	mu      sync.RWMutex
	payload JobStatusPayload
	cancel  context.CancelFunc
}

type JobRegistry struct {
	mu      sync.RWMutex
	jobs    map[string]*trackedJob
	seq     int64
	onEvent func(JobStatusPayload)
}

func NewJobRegistry(onEvent func(JobStatusPayload)) *JobRegistry {
	return &JobRegistry{
		jobs:    make(map[string]*trackedJob),
		onEvent: onEvent,
	}
}

func (r *JobRegistry) Start(
	baseCtx context.Context,
	spec sandbox.ConnectorCommandSpec,
	directoryID string,
	requestedID string,
) (JobStatusPayload, error) {
	if len(spec.Argv) == 0 {
		return JobStatusPayload{}, ErrInvalidRequest
	}
	r.mu.Lock()
	r.seq++
	id := strings.TrimSpace(requestedID)
	if id == "" {
		id = fmt.Sprintf("job-%d-%d", time.Now().UTC().UnixMilli(), r.seq)
	}
	if _, exists := r.jobs[id]; exists {
		r.mu.Unlock()
		return JobStatusPayload{}, errors.New("job already exists")
	}
	runCtx, cancel := context.WithCancel(baseCtx)
	entry := &trackedJob{
		cancel: cancel,
		payload: JobStatusPayload{
			JobID:       id,
			DirectoryID: directoryID,
			Command:     strings.Join(spec.Argv, " "),
			State:       jobRunning,
		},
	}
	r.jobs[id] = entry
	r.mu.Unlock()

	go r.runTracked(runCtx, entry, spec)
	return r.snapshot(entry), nil
}

func (r *JobRegistry) runTracked(runCtx context.Context, entry *trackedJob, spec sandbox.ConnectorCommandSpec) {
	res, err := sandbox.RunConnectorCommand(runCtx, spec)
	entry.mu.Lock()
	entry.payload.ExitCode = res.ExitCode
	entry.payload.StdoutTail = clipTail(res.Stdout, maxJobTailBytes)
	entry.payload.StderrTail = clipTail(res.Stderr, maxJobTailBytes)
	switch {
	case errors.Is(runCtx.Err(), context.Canceled):
		entry.payload.State = jobCanceled
	case err != nil:
		entry.payload.State = jobFailed
		entry.payload.Error = err.Error()
	case res.TimedOut:
		entry.payload.State = jobFailed
		entry.payload.Error = "command timed out"
	case res.ExitCode != 0:
		entry.payload.State = jobFailed
	default:
		entry.payload.State = jobSucceeded
	}
	snap := entry.payload
	entry.mu.Unlock()
	if r.onEvent != nil {
		r.onEvent(snap)
	}
}

func (r *JobRegistry) lookup(jobID string) (*trackedJob, bool) {
	r.mu.RLock()
	entry, ok := r.jobs[strings.TrimSpace(jobID)]
	r.mu.RUnlock()
	return entry, ok
}

func (r *JobRegistry) Status(jobID string) (JobStatusPayload, bool) {
	entry, ok := r.lookup(jobID)
	if !ok {
		return JobStatusPayload{}, false
	}
	return r.snapshot(entry), true
}

func (r *JobRegistry) Cancel(jobID string) (JobStatusPayload, bool) {
	entry, ok := r.lookup(jobID)
	if !ok {
		return JobStatusPayload{}, false
	}
	if entry.cancel != nil {
		entry.cancel()
	}
	return r.snapshot(entry), true
}

func (r *JobRegistry) List() []JobStatusPayload {
	r.mu.RLock()
	out := make([]JobStatusPayload, 0, len(r.jobs))
	for _, entry := range r.jobs {
		out = append(out, r.snapshot(entry))
	}
	r.mu.RUnlock()
	return out
}

func (r *JobRegistry) CancelAll() {
	r.mu.RLock()
	entries := make([]*trackedJob, 0, len(r.jobs))
	for _, entry := range r.jobs {
		entries = append(entries, entry)
	}
	r.mu.RUnlock()
	for _, entry := range entries {
		if entry.cancel != nil {
			entry.cancel()
		}
	}
}

func (r *JobRegistry) snapshot(entry *trackedJob) JobStatusPayload {
	entry.mu.RLock()
	defer entry.mu.RUnlock()
	return entry.payload
}

func (r *JobRegistry) MarshalListJSON() (json.RawMessage, error) {
	return json.Marshal(struct {
		Jobs []JobStatusPayload `json:"jobs"`
	}{Jobs: r.List()})
}

func clipTail(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	return s[len(s)-maxBytes:]
}
