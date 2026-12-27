package automations

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type exitCoder interface {
	ExitCode() int
}

type PrecheckRequest struct {
	RunID          string
	AutomationID   string
	WorkDir        string
	PrecheckCmd    string
	MaxConcurrency int
	Now            time.Time
	Timeout        time.Duration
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
	runID := strings.TrimSpace(req.RunID)
	if runID == "" {
		runID = fmt.Sprintf("arun-%d-%d", now.UnixMilli(), s.nextSeq.Add(1))
	}
	if !s.AcquireSlot(autoID, req.MaxConcurrency) {
		rec := buildRunRecord(runID, autoID, StatusDeferredConcurrency, 0, "", now, now)
		s.RecordRun(rec)
		return false, rec
	}
	precheckCmd := strings.TrimSpace(req.PrecheckCmd)
	if precheckCmd == "" {
		rec := buildRunRecord(runID, autoID, StatusDispatched, 0, "", now, time.Time{})
		s.RecordRun(rec)
		return true, rec
	}
	return s.runAndRecordPrecheck(ctx, req, runID, autoID, precheckCmd, now)
}

func (s *Scheduler) runAndRecordPrecheck(
	ctx context.Context,
	req PrecheckRequest,
	runID, autoID, precheckCmd string,
	now time.Time,
) (bool, *clefpb.AutomationRunRecord) {
	start := time.Now()
	exitCode, output := s.executePrecheck(ctx, autoID, req.WorkDir, precheckCmd, req.Timeout)
	finishedAt := now.Add(time.Since(start))
	if exitCode != 0 {
		s.ReleaseSlot(autoID)
		rec := buildRunRecord(runID, autoID, StatusSkippedPrecheck, exitCode, output, now, finishedAt)
		s.RecordRun(rec)
		return false, rec
	}
	rec := buildRunRecord(runID, autoID, StatusDispatched, 0, output, now, time.Time{})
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
	runCtx, cancel := s.precheckContext(ctx, requestedTimeout)
	defer cancel()

	spec := buildPrecheckExecSpec(automationID, workDir, precheckCmd, layout, s.userHome)
	prepared, err := s.driver.Prepare(runCtx, spec)
	if err != nil {
		return -1, err.Error()
	}
	if prepared.Cleanup != nil {
		defer prepared.Cleanup()
	}

	outBuf := sandbox.NewOutputBuffer(s.maxPrecheckOutputBytes)
	prepared.Cmd.Stdout = outBuf
	prepared.Cmd.Stderr = outBuf

	runErr := prepared.Cmd.Run()
	return parsePrecheckOutcome(runCtx, runErr, outBuf.String())
}

func (s *Scheduler) precheckContext(ctx context.Context, requested time.Duration) (context.Context, context.CancelFunc) {
	timeout := requested
	if timeout <= 0 {
		timeout = s.defaultPrecheckTimeout
	}
	return context.WithTimeout(ctx, min(timeout, s.maxPrecheckTimeout))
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
		SessionID:       sandbox.CommandSessionID("precheck", automationID),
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
