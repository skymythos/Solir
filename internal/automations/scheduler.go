package automations

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"google.golang.org/protobuf/proto"
)

const (
	StatusDispatched          = "dispatched"
	StatusSkippedPrecheck     = "skipped_precheck"
	StatusDeferredWakeSettle  = "deferred_wake_settle"
	StatusDeferredConcurrency = "deferred_concurrency"
	StatusFailed              = "failed"

	DefaultMaxHistory             = 200
	DefaultMaxConcurrency         = 1
	DefaultMaxGlobalConcurrency   = 4
	DefaultWakeSettleSec          = 60
	DefaultClockJumpThreshold     = 90 * time.Second
	DefaultPrecheckTimeout        = 15 * time.Second
	MaxPrecheckTimeout            = 60 * time.Second
	DefaultMaxPrecheckOutputBytes = 16 * 1024
)

type exitCoder interface {
	ExitCode() int
}

type SchedulerConfig struct {
	SolirHome              string
	Driver                 sandbox.Driver
	Layout                 *sandbox.SandboxLayout
	UserHome               string
	MaxHistory             int
	MaxGlobalConcurrency   int
	DefaultWakeSettleSec   int
	ClockJumpThreshold     time.Duration
	DefaultPrecheckTimeout time.Duration
	MaxPrecheckTimeout     time.Duration
	MaxPrecheckOutputBytes int
	Now                    func() time.Time
}

type PrecheckRequest struct {
	RunID          string
	AutomationID   string
	SessionID      string
	TriggerKind    string
	WorkDir        string
	PrecheckCmd    string
	MaxConcurrency int
	WakeSettleSec  int
	ForceManual    bool
	Now            time.Time
	Timeout        time.Duration
}

type persistedRunRecord struct {
	RunID            string `json:"runId"`
	AutomationID     string `json:"automationId"`
	SessionID        string `json:"sessionId,omitempty"`
	TriggerKind      string `json:"triggerKind"`
	Status           string `json:"status"`
	PrecheckExitCode int32  `json:"precheckExitCode"`
	PrecheckOutput   string `json:"precheckOutput,omitempty"`
	StartedAt        string `json:"startedAt"`
	FinishedAt       string `json:"finishedAt,omitempty"`
}

type persistedRunHistory struct {
	Version int                  `json:"version"`
	Runs    []persistedRunRecord `json:"runs"`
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
	clockJumpThreshold     time.Duration
	defaultPrecheckTimeout time.Duration
	maxPrecheckTimeout     time.Duration
	maxPrecheckOutputBytes int
	now                    func() time.Time
	nextSeq                atomic.Int64

	mu              sync.RWMutex
	runs            []*clefpb.AutomationRunRecord
	activeByAuto    map[string]int
	activeTotal     int
	lastTickAt      time.Time
	lastWakeAt      time.Time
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
		clockJumpThreshold:     positiveDurationOr(cfg.ClockJumpThreshold, DefaultClockJumpThreshold),
		defaultPrecheckTimeout: defaultTimeout,
		maxPrecheckTimeout:     maxTimeout,
		maxPrecheckOutputBytes: positiveIntOr(cfg.MaxPrecheckOutputBytes, DefaultMaxPrecheckOutputBytes),
		now:                    nowFn,
		activeByAuto:           make(map[string]int),
	}
}

func (s *Scheduler) NotifyWake(now time.Time, settleSec int) {
	if now.IsZero() {
		now = s.now()
	}
	s.mu.Lock()
	s.notifyWakeLocked(now, settleSec)
	s.mu.Unlock()
}

func (s *Scheduler) CheckClockJump(now time.Time, settleSec int) bool {
	if now.IsZero() {
		now = s.now()
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.lastTickAt.IsZero() {
		s.lastTickAt = now
		return false
	}
	wallDelta := now.Round(0).Sub(s.lastTickAt.Round(0))
	s.lastTickAt = now
	if wallDelta > s.clockJumpThreshold {
		s.notifyWakeLocked(now, settleSec)
		return true
	}
	return false
}

func (s *Scheduler) WakeSettleUntil() time.Time {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.wakeSettleUntil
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

func (s *Scheduler) ActiveRuns() int32 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return clampInt32(s.activeTotal)
}

func (s *Scheduler) ActiveRunsFor(automationID string) int {
	cleanID := strings.TrimSpace(automationID)
	if cleanID == "" {
		return 0
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.activeByAuto[cleanID]
}

func (s *Scheduler) RecordRun(rec *clefpb.AutomationRunRecord) {
	if rec == nil {
		return
	}
	cloned := cloneRunRecord(rec)

	s.mu.Lock()
	upsertRunRecordLocked(&s.runs, cloned, s.maxHistory)
	snapshot := encodePersistedHistory(s.runs)
	path := s.historyPath
	s.mu.Unlock()

	if path == "" {
		return
	}
	if err := savePersistedHistory(path, snapshot); err != nil {
		slog.Warn("persist automation run history failed", "path", path, "err", err)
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

func (s *Scheduler) EvaluateAndRecordPrecheck(
	ctx context.Context,
	req PrecheckRequest,
) (bool, *clefpb.AutomationRunRecord) {
	return s.EvaluateRunGate(ctx, req)
}

func (s *Scheduler) EvaluateRunGate(
	ctx context.Context,
	req PrecheckRequest,
) (bool, *clefpb.AutomationRunRecord) {
	now := req.Now
	if now.IsZero() {
		now = s.now()
	}
	autoID := strings.TrimSpace(req.AutomationID)
	triggerKind := resolveTriggerKind(req.TriggerKind, req.ForceManual)
	runID := strings.TrimSpace(req.RunID)
	if runID == "" {
		runID = fmt.Sprintf("arun-%d-%d", now.UnixMilli(), s.nextSeq.Add(1))
	}
	if !req.ForceManual && s.isWakeSettling(now, req.WakeSettleSec) {
		rec := buildRunRecord(runID, autoID, req.SessionID, triggerKind, StatusDeferredWakeSettle, 0, "", now, now)
		s.RecordRun(rec)
		return false, rec
	}
	if !s.AcquireSlot(autoID, req.MaxConcurrency) {
		rec := buildRunRecord(runID, autoID, req.SessionID, triggerKind, StatusDeferredConcurrency, 0, "", now, now)
		s.RecordRun(rec)
		return false, rec
	}
	precheckCmd := strings.TrimSpace(req.PrecheckCmd)
	if precheckCmd == "" {
		rec := buildRunRecord(runID, autoID, req.SessionID, triggerKind, StatusDispatched, 0, "", now, time.Time{})
		s.RecordRun(rec)
		return true, rec
	}
	return s.runAndRecordPrecheck(ctx, req, runID, autoID, triggerKind, precheckCmd, now)
}

func (s *Scheduler) runAndRecordPrecheck(
	ctx context.Context,
	req PrecheckRequest,
	runID, autoID, triggerKind, precheckCmd string,
	now time.Time,
) (bool, *clefpb.AutomationRunRecord) {
	start := time.Now()
	exitCode, output := s.executePrecheck(ctx, autoID, req.WorkDir, precheckCmd, req.Timeout)
	finishedAt := now.Add(time.Since(start))
	if exitCode != 0 {
		s.ReleaseSlot(autoID)
		rec := buildRunRecord(runID, autoID, req.SessionID, triggerKind, StatusSkippedPrecheck, exitCode, output, now, finishedAt)
		s.RecordRun(rec)
		return false, rec
	}
	rec := buildRunRecord(runID, autoID, req.SessionID, triggerKind, StatusDispatched, 0, output, now, time.Time{})
	s.RecordRun(rec)
	return true, rec
}

func (s *Scheduler) executePrecheck(
	ctx context.Context,
	automationID, workDir, precheckCmd string,
	requestedTimeout time.Duration,
) (int32, string) {
	layout, cleanupLayout, err := s.resolveLayout()
	if err != nil {
		return -1, err.Error()
	}
	if cleanupLayout != nil {
		defer cleanupLayout()
	}
	runCtx, cancel := context.WithTimeout(ctx, s.resolvePrecheckTimeout(requestedTimeout))
	defer cancel()

	spec := buildPrecheckExecSpec(automationID, workDir, precheckCmd, layout, s.userHome)
	prepared, err := s.driver.Prepare(runCtx, spec)
	if err != nil {
		return -1, err.Error()
	}
	if prepared.Cleanup != nil {
		defer prepared.Cleanup()
	}

	outBuf := &limitedSyncBuffer{max: s.maxPrecheckOutputBytes}
	prepared.Cmd.Stdout = outBuf
	prepared.Cmd.Stderr = outBuf

	runErr := prepared.Cmd.Run()
	return parsePrecheckOutcome(runCtx, runErr, outBuf.String())
}

func (s *Scheduler) notifyWakeLocked(now time.Time, settleSec int) {
	sec := positiveIntOr(settleSec, s.defaultWakeSettleSec)
	until := now.Add(time.Duration(sec) * time.Second)
	s.lastWakeAt = now
	if until.After(s.wakeSettleUntil) {
		s.wakeSettleUntil = until
	}
}

func (s *Scheduler) isWakeSettling(now time.Time, perAutoSettleSec int) bool {
	s.mu.RLock()
	lastWake := s.lastWakeAt
	globalUntil := s.wakeSettleUntil
	s.mu.RUnlock()

	effectiveUntil := globalUntil
	if perAutoSettleSec > 0 && !lastWake.IsZero() {
		effectiveUntil = lastWake.Add(time.Duration(perAutoSettleSec) * time.Second)
	}
	if effectiveUntil.IsZero() {
		return false
	}
	return now.Before(effectiveUntil)
}

func (s *Scheduler) resolvePrecheckTimeout(requested time.Duration) time.Duration {
	timeout := requested
	if timeout <= 0 {
		timeout = s.defaultPrecheckTimeout
	}
	if timeout > s.maxPrecheckTimeout {
		return s.maxPrecheckTimeout
	}
	return timeout
}

func (s *Scheduler) resolveLayout() (*sandbox.SandboxLayout, func(), error) {
	if s.layout != nil {
		return s.layout, nil, nil
	}
	if s.solirHome != "" {
		layout, err := sandbox.NewLayout(filepath.Join(s.solirHome, "sandbox"))
		if err != nil {
			return nil, nil, err
		}
		return layout, nil, nil
	}
	tmpDir, err := os.MkdirTemp("", "solir-auto-sbx-*")
	if err != nil {
		return nil, nil, err
	}
	cleanup := func() {
		if rmErr := os.RemoveAll(tmpDir); rmErr != nil {
			slog.Debug("automation sandbox cleanup failed", "path", tmpDir, "err", rmErr)
		}
	}
	layout, err := sandbox.NewLayout(tmpDir)
	if err != nil {
		cleanup()
		return nil, nil, err
	}
	return layout, cleanup, nil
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
	records := make([]*clefpb.AutomationRunRecord, 0, len(persisted.Runs))
	for _, item := range persisted.Runs {
		records = append(records, &clefpb.AutomationRunRecord{
			RunId:            item.RunID,
			AutomationId:     item.AutomationID,
			SessionId:        item.SessionID,
			TriggerKind:      item.TriggerKind,
			Status:           item.Status,
			PrecheckExitCode: item.PrecheckExitCode,
			PrecheckOutput:   item.PrecheckOutput,
			StartedAt:        item.StartedAt,
			FinishedAt:       item.FinishedAt,
		})
	}
	if len(records) > s.maxHistory {
		records = records[len(records)-s.maxHistory:]
	}
	s.runs = records
	return nil
}

func buildPrecheckExecSpec(
	automationID, workDir, precheckCmd string,
	layout *sandbox.SandboxLayout,
	userHome string,
) sandbox.ExecSpec {
	cleanDir := strings.TrimSpace(workDir)
	var grants []sandbox.PathGrant
	if cleanDir != "" {
		grants = []sandbox.PathGrant{{
			Path:   cleanDir,
			Scope:  sandbox.ScopeOnce,
			Access: sandbox.AccessReadOnly,
		}}
	}
	return sandbox.ExecSpec{
		SessionID:       sanitizeSessionSegment("precheck-" + automationID),
		ProfileID:       "default",
		WorkDir:         cleanDir,
		ReadOnlyWorkDir: true,
		Binary:          "/bin/sh",
		Args:            []string{"-c", precheckCmd},
		Env: map[string]string{
			"SOLIR_AUTOMATION_ID": automationID,
		},
		Layout:   layout,
		UserHome: userHome,
		Grants:   grants,
	}
}

func parsePrecheckOutcome(runCtx context.Context, runErr error, output string) (int32, string) {
	if runErr == nil {
		return 0, output
	}
	if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
		if strings.TrimSpace(output) == "" {
			return -1, "precheck timed out"
		}
		return -1, output
	}
	var exitErr exitCoder
	if errors.As(runErr, &exitErr) {
		return clampInt32(exitErr.ExitCode()), output
	}
	if strings.TrimSpace(output) == "" {
		return -1, runErr.Error()
	}
	return -1, output
}

func buildRunRecord(
	runID, automationID, sessionID, triggerKind, status string,
	exitCode int32,
	output string,
	startedAt, finishedAt time.Time,
) *clefpb.AutomationRunRecord {
	rec := &clefpb.AutomationRunRecord{
		RunId:            runID,
		AutomationId:     automationID,
		SessionId:        strings.TrimSpace(sessionID),
		TriggerKind:      triggerKind,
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

func resolveTriggerKind(raw string, forceManual bool) string {
	clean := strings.TrimSpace(raw)
	if clean != "" {
		return clean
	}
	if forceManual {
		return "manual"
	}
	return "cron"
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
	for i := len(runs) - 1; i >= 0; i-- {
		rec := runs[i]
		if automationID != "" && rec.GetAutomationId() != automationID {
			continue
		}
		out = append(out, cloneRunRecord(rec))
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out
}

func cloneRunRecord(rec *clefpb.AutomationRunRecord) *clefpb.AutomationRunRecord {
	cloned, ok := proto.Clone(rec).(*clefpb.AutomationRunRecord)
	if !ok {
		return &clefpb.AutomationRunRecord{}
	}
	return cloned
}

func encodePersistedHistory(runs []*clefpb.AutomationRunRecord) persistedRunHistory {
	items := make([]persistedRunRecord, 0, len(runs))
	for _, rec := range runs {
		items = append(items, persistedRunRecord{
			RunID:            rec.GetRunId(),
			AutomationID:     rec.GetAutomationId(),
			SessionID:        rec.GetSessionId(),
			TriggerKind:      rec.GetTriggerKind(),
			Status:           rec.GetStatus(),
			PrecheckExitCode: rec.GetPrecheckExitCode(),
			PrecheckOutput:   rec.GetPrecheckOutput(),
			StartedAt:        rec.GetStartedAt(),
			FinishedAt:       rec.GetFinishedAt(),
		})
	}
	return persistedRunHistory{
		Version: 1,
		Runs:    items,
	}
}

func savePersistedHistory(path string, payload persistedRunHistory) error {
	raw, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return fmt.Errorf("encode automation run history: %w", err)
	}
	return writeFileAtomic0600(path, raw)
}

func writeFileAtomic0600(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmpFile, err := os.CreateTemp(dir, ".solir-auto-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	committed := false
	defer func() {
		if !committed {
			_ = tmpFile.Close()
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmpFile.Chmod(0o600); err != nil {
		return err
	}
	if _, err := tmpFile.Write(data); err != nil {
		return err
	}
	if err := tmpFile.Sync(); err != nil {
		return err
	}
	if err := tmpFile.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	committed = true
	return nil
}

func sanitizeSessionSegment(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		isAlphaNum := (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')
		if isAlphaNum || r == '-' || r == '_' {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('-')
	}
	if b.Len() == 0 {
		return "precheck"
	}
	return b.String()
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

type limitedSyncBuffer struct {
	mu  sync.Mutex
	max int
	buf bytes.Buffer
}

func (b *limitedSyncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()

	total := len(p)
	remaining := b.max - b.buf.Len()
	if remaining <= 0 {
		return total, nil
	}
	if len(p) > remaining {
		p = p[:remaining]
	}
	if _, err := b.buf.Write(p); err != nil {
		return 0, err
	}
	return total, nil
}

func (b *limitedSyncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}
