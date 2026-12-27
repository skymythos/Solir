package automations

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

const (
	StatusDispatched          = "dispatched"
	StatusSkippedPrecheck     = "skipped_precheck"
	StatusDeferredConcurrency = "deferred_concurrency"
	StatusFailed              = "failed"

	DefaultMaxHistory             = 200
	DefaultMaxConcurrency         = 1
	DefaultMaxGlobalConcurrency   = 4
	DefaultWakeSettleSec          = 60
	DefaultPrecheckTimeout        = 15 * time.Second
	MaxPrecheckTimeout            = 60 * time.Second
	DefaultMaxPrecheckOutputBytes = 16 * 1024
)

type SchedulerConfig struct {
	SolirHome              string
	Driver                 sandbox.Driver
	Layout                 *sandbox.SandboxLayout
	UserHome               string
	MaxHistory             int
	MaxGlobalConcurrency   int
	DefaultWakeSettleSec   int
	DefaultPrecheckTimeout time.Duration
	MaxPrecheckTimeout     time.Duration
	MaxPrecheckOutputBytes int
	Now                    func() time.Time
}

type persistedRunHistory struct {
	Runs statefile.Messages[*clefpb.AutomationRunRecord] `json:"runs"`
}

type Scheduler struct {
	solirHome              string
	historyPath            string
	driver                 sandbox.Driver
	layout                 *sandbox.SandboxLayout
	userHome               string
	maxHistory             int
	maxGlobalConcurrency   int
	defaultWakeSettleSec   int
	defaultPrecheckTimeout time.Duration
	maxPrecheckTimeout     time.Duration
	maxPrecheckOutputBytes int
	now                    func() time.Time
	nextSeq                atomic.Int64

	mu              sync.RWMutex
	runs            []*clefpb.AutomationRunRecord
	activeByAuto    map[string]int
	activeTotal     int
	wakeSettleUntil time.Time
}

func NewScheduler(cfg SchedulerConfig) (*Scheduler, error) {
	s := buildSchedulerDefaults(cfg)
	if s.historyPath == "" {
		return s, nil
	}
	if err := os.MkdirAll(filepath.Dir(s.historyPath), 0o700); err != nil {
		return nil, fmt.Errorf("create automation meta dir: %w", err)
	}
	if err := s.loadHistory(); err != nil {
		return nil, err
	}
	return s, nil
}

func buildSchedulerDefaults(cfg SchedulerConfig) *Scheduler {
	driver := cfg.Driver
	if driver == nil {
		driver = sandbox.NewDefaultDriver()
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	home := strings.TrimSpace(cfg.SolirHome)
	historyPath := ""
	if home != "" {
		historyPath = filepath.Join(home, "meta", "automation_runs.json")
	}
	defaultTimeout := positiveDurationOr(cfg.DefaultPrecheckTimeout, DefaultPrecheckTimeout)
	maxTimeout := positiveDurationOr(cfg.MaxPrecheckTimeout, MaxPrecheckTimeout)
	if defaultTimeout > maxTimeout {
		defaultTimeout = maxTimeout
	}
	return &Scheduler{
		solirHome:              home,
		historyPath:            historyPath,
		driver:                 driver,
		layout:                 cfg.Layout,
		userHome:               strings.TrimSpace(cfg.UserHome),
		maxHistory:             positiveIntOr(cfg.MaxHistory, DefaultMaxHistory),
		maxGlobalConcurrency:   positiveIntOr(cfg.MaxGlobalConcurrency, DefaultMaxGlobalConcurrency),
		defaultWakeSettleSec:   positiveIntOr(cfg.DefaultWakeSettleSec, DefaultWakeSettleSec),
		defaultPrecheckTimeout: defaultTimeout,
		maxPrecheckTimeout:     maxTimeout,
		maxPrecheckOutputBytes: positiveIntOr(cfg.MaxPrecheckOutputBytes, DefaultMaxPrecheckOutputBytes),
		now:                    nowFn,
		activeByAuto:           make(map[string]int),
	}
}

func (s *Scheduler) NotifyWake() {
	until := s.now().Add(time.Duration(s.defaultWakeSettleSec) * time.Second)
	s.mu.Lock()
	defer s.mu.Unlock()
	if until.After(s.wakeSettleUntil) {
		s.wakeSettleUntil = until
	}
}

func (s *Scheduler) AcquireSlot(automationID string, maxConcurrency int) bool {
	cleanID := strings.TrimSpace(automationID)
	if cleanID == "" {
		return false
	}
	capForAuto := positiveIntOr(maxConcurrency, DefaultMaxConcurrency)

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.activeTotal >= s.maxGlobalConcurrency {
		return false
	}
	if s.activeByAuto[cleanID] >= capForAuto {
		return false
	}
	s.activeByAuto[cleanID]++
	s.activeTotal++
	return true
}

func (s *Scheduler) ReleaseSlot(automationID string) {
	cleanID := strings.TrimSpace(automationID)
	if cleanID == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	cur := s.activeByAuto[cleanID]
	if cur <= 0 {
		return
	}
	if cur == 1 {
		delete(s.activeByAuto, cleanID)
	}
	if cur > 1 {
		s.activeByAuto[cleanID] = cur - 1
	}
	if s.activeTotal > 0 {
		s.activeTotal--
	}
}

func (s *Scheduler) RecordRun(rec *clefpb.AutomationRunRecord) {
	if rec == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	upsertRunRecordLocked(&s.runs, proto.CloneOf(rec), s.maxHistory)
	if s.historyPath == "" {
		return
	}
	if err := statefile.WriteJSON(s.historyPath, persistedRunHistory{Runs: s.runs}); err != nil {
		slog.Warn("persist automation run history failed", "path", s.historyPath, "err", err)
	}
}

func (s *Scheduler) ListHistory(automationID string, limit int) *clefpb.AutomationRunHistoryResponse {
	filterID := strings.TrimSpace(automationID)
	now := s.now()

	s.mu.RLock()
	matched := collectMatchingRuns(s.runs, filterID, limit)
	activeRuns := clampInt32(s.activeTotal)
	var settleUnixMs int64
	if !s.wakeSettleUntil.IsZero() && now.Before(s.wakeSettleUntil) {
		settleUnixMs = s.wakeSettleUntil.UnixMilli()
	}
	s.mu.RUnlock()

	return &clefpb.AutomationRunHistoryResponse{
		Runs:                  matched,
		WakeSettleUntilUnixMs: settleUnixMs,
		ActiveRuns:            activeRuns,
	}
}

func (s *Scheduler) loadHistory() error {
	raw, err := os.ReadFile(s.historyPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("read automation run history: %w", err)
	}
	var persisted persistedRunHistory
	if err := json.Unmarshal(raw, &persisted); err != nil {
		return fmt.Errorf("decode automation run history: %w", err)
	}
	records := persisted.Runs
	if len(records) > s.maxHistory {
		records = records[len(records)-s.maxHistory:]
	}
	s.runs = records
	return nil
}

func buildRunRecord(
	runID, automationID, status string,
	exitCode int32,
	output string,
	startedAt, finishedAt time.Time,
) *clefpb.AutomationRunRecord {
	rec := &clefpb.AutomationRunRecord{
		RunId:            runID,
		AutomationId:     automationID,
		TriggerKind:      "manual",
		Status:           status,
		PrecheckExitCode: exitCode,
		PrecheckOutput:   output,
		StartedAt:        startedAt.UTC().Format(time.RFC3339),
	}
	if !finishedAt.IsZero() {
		rec.FinishedAt = finishedAt.UTC().Format(time.RFC3339)
	}
	return rec
}

func upsertRunRecordLocked(runs *[]*clefpb.AutomationRunRecord, rec *clefpb.AutomationRunRecord, maxHistory int) {
	if idx := findRunRecordIndex(*runs, rec.GetRunId()); idx >= 0 {
		(*runs)[idx] = rec
		return
	}
	*runs = append(*runs, rec)
	if len(*runs) > maxHistory {
		*runs = (*runs)[len(*runs)-maxHistory:]
	}
}

func findRunRecordIndex(runs []*clefpb.AutomationRunRecord, runID string) int {
	if runID == "" {
		return -1
	}
	for i, existing := range runs {
		if existing.GetRunId() == runID {
			return i
		}
	}
	return -1
}

func collectMatchingRuns(
	runs []*clefpb.AutomationRunRecord,
	automationID string,
	limit int,
) []*clefpb.AutomationRunRecord {
	out := make([]*clefpb.AutomationRunRecord, 0, len(runs))
	for _, rec := range slices.Backward(runs) {

		if automationID != "" && rec.GetAutomationId() != automationID {
			continue
		}
		out = append(out, proto.CloneOf(rec))
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out
}

func positiveIntOr(val, fallback int) int {
	if val > 0 {
		return val
	}
	return fallback
}

func positiveDurationOr(val, fallback time.Duration) time.Duration {
	if val > 0 {
		return val
	}
	return fallback
}

func clampInt32(v int) int32 {
	if v > math.MaxInt32 {
		return math.MaxInt32
	}
	if v < math.MinInt32 {
		return math.MinInt32
	}
	return int32(v)
}
