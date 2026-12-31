package orchestration

import (
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const (
	WakePolicyAllDone          = "all_done"
	WakePolicyFailureOrAllDone = "failure_or_all_done"
	WakePolicyEachDone         = "each_done"
)

type Summary struct {
	ReplacesRunID     string        `json:"-"`
	ExpectsChanges    bool          `json:"expects_changes,omitempty"`
	NeedsInspection   bool          `json:"needs_inspection,omitempty"`
	RunID             string        `json:"run_id,omitempty"`
	AfterReview       func(Summary) `json:"-"`
	ThreadID          string        `json:"thread_id"`
	WaveID            string        `json:"wave_id,omitempty"`
	Title             string        `json:"title"`
	CLI               string        `json:"cli,omitempty"`
	Model             string        `json:"model,omitempty"`
	Effort            string        `json:"effort,omitempty"`
	Branch            string        `json:"branch"`
	Status            string        `json:"status"`
	ChangedFiles      []string      `json:"changed_files,omitempty"`
	DiffSummary       string        `json:"diff_summary"`
	ProducedArtifacts []string      `json:"produced_artifacts,omitempty"`
	MemoryUpdated     bool          `json:"memory_updated,omitempty"`
	OutputTail        string        `json:"output_tail,omitempty"`
	Error             string        `json:"error,omitempty"`
}

type Wave struct {
	ParentRevision   string    `json:"parentRevision,omitempty"`
	ParentRunID      string    `json:"parentRunId,omitempty"`
	Starts           int       `json:"starts,omitempty"`
	DispatchClosed   bool      `json:"dispatchClosed,omitempty"`
	Approved         bool      `json:"approved,omitempty"`
	Synchronous      bool      `json:"synchronous,omitempty"`
	Epoch            int64     `json:"epoch,omitempty"`
	Scope            string    `json:"scope,omitempty"`
	Slots            []Slot    `json:"slots,omitempty"`
	Limits           Limits    `json:"limits"`
	WaveID           string    `json:"waveId"`
	ProjectID        string    `json:"projectId"`
	ParentSessionID  string    `json:"parentSessionId"`
	WakePolicy       string    `json:"wakePolicy"`
	WaveDepth        int       `json:"waveDepth"`
	PendingThreadIDs []string  `json:"pendingThreadIds,omitempty"`
	Completed        []Summary `json:"completed,omitempty"`
	UpdatedAt        string    `json:"updatedAt"`
}

type Wake struct {
	ParentRunID       string    `json:"parentRunId,omitempty"`
	ID                string    `json:"id,omitempty"`
	UnconfirmedParent string    `json:"unconfirmedParent,omitempty"`
	ReviewID          string    `json:"reviewId,omitempty"`
	Stage             string    `json:"stage,omitempty"`
	RunID             string    `json:"runId,omitempty"`
	Approved          bool      `json:"approved,omitempty"`
	Epoch             int64     `json:"epoch,omitempty"`
	Scope             string    `json:"scope,omitempty"`
	WaveLimit         int       `json:"waveLimit,omitempty"`
	RepairLimit       int       `json:"repairLimit"`
	RepairsUsed       int       `json:"repairsUsed,omitempty"`
	Repair            *Slot     `json:"repair,omitempty"`
	Held              []Slot    `json:"held,omitempty"`
	Detail            string    `json:"detail,omitempty"`
	ParentSessionID   string    `json:"parentSessionId"`
	ProjectID         string    `json:"projectId"`
	WaveID            string    `json:"waveId"`
	WaveDepth         int       `json:"waveDepth"`
	Reason            string    `json:"reason"`
	Summaries         []Summary `json:"summaries"`
	CreatedAt         string    `json:"createdAt"`
}

func NormalizeWakePolicy(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case WakePolicyEachDone:
		return WakePolicyEachDone
	case WakePolicyFailureOrAllDone:
		return WakePolicyFailureOrAllDone
	default:
		return WakePolicyAllDone
	}
}

func DrainReason(wave *Wave, latest Summary) string {
	switch wave.WakePolicy {
	case WakePolicyEachDone:
		return WakePolicyEachDone
	case WakePolicyFailureOrAllDone:
		if latest.Status == sessionlog.RunFailed || latest.Error != "" {
			return "failure"
		}
		if len(wave.Slots) == 0 && len(wave.Completed) > 0 {
			return WakePolicyAllDone
		}
		return ""
	default:
		if len(wave.Slots) == 0 && len(wave.Completed) > 0 {
			return WakePolicyAllDone
		}
		return ""
	}
}

func (r Summary) InvalidReadOnlyReport() bool {
	return r.Status != sessionlog.RunDone || r.Error != "" || len(r.ChangedFiles) != 0
}

func (w Wake) CanVerify() bool {
	return w.Reason == WakePolicyAllDone && strings.HasPrefix(w.WaveID, "run-")
}

func (w Wake) DirectReviewTargets() map[string]bool {
	if w.Approved || !w.CanVerify() {
		return nil
	}
	targets := make(map[string]bool, len(w.Summaries))
	hasEdit := false
	for _, summary := range w.Summaries {
		targets[summary.ThreadID] = summary.ExpectsChanges
		hasEdit = hasEdit || summary.ExpectsChanges
	}
	if !hasEdit {
		return nil
	}
	return targets
}
