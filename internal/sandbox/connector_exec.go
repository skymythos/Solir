package sandbox

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

var (
	ErrForbiddenConnectorDirectory = errors.New("directory violates connector security red lines")
	ErrPathOutsideRoot             = errors.New("target path escapes authorized root directory")
)

type ConnectorExecResult struct {
	ExitCode int
	Stdout   string
	Stderr   string
	TimedOut bool
}

type ConnectorCommandSpec struct {
	Driver      Driver
	SandboxRoot string
	UserHome    string
	RootDir     string
	SessionID   string
	Argv        []string
	Env         map[string]string
	Timeout     time.Duration
}

func expandHomePrefix(raw, userHome string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.ContainsAny(trimmed, "\x00\r\n") {
		return "", ErrForbiddenConnectorDirectory
	}
	if trimmed == "~" || strings.HasPrefix(trimmed, "~/") || strings.HasPrefix(trimmed, "~\\") {
		if strings.TrimSpace(userHome) == "" {
			return "", ErrForbiddenConnectorDirectory
		}
		if trimmed == "~" {
			return "", ErrForbiddenConnectorDirectory
		}
		rel := strings.TrimLeft(trimmed[2:], "/\\")
		if rel == "" {
			return "", ErrForbiddenConnectorDirectory
		}
		return filepath.Join(userHome, rel), nil
	}
	return trimmed, nil
}

func ValidateConnectorDirectory(raw, userHome string) (string, error) {
	expanded, err := expandHomePrefix(raw, userHome)
	if err != nil {
		return "", err
	}
	if !filepath.IsAbs(expanded) {
		return "", ErrForbiddenConnectorDirectory
	}
	clean := filepath.Clean(expanded)
	if err := ValidateGrantPath(clean, userHome); err != nil {
		return "", fmt.Errorf("%w: %w", ErrForbiddenConnectorDirectory, err)
	}
	if resolved, evalErr := filepath.EvalSymlinks(clean); evalErr == nil {
		resolvedClean := filepath.Clean(resolved)
		if err := ValidateGrantPath(resolvedClean, userHome); err != nil {
			return "", fmt.Errorf("%w: %w", ErrForbiddenConnectorDirectory, err)
		}
		return resolvedClean, nil
	}
	return clean, nil
}

func ValidateJailedPath(rootDir, target string) (string, error) {
	if strings.ContainsAny(rootDir, "\x00\r\n") || strings.ContainsAny(target, "\x00\r\n") {
		return "", ErrPathOutsideRoot
	}
	cleanRoot := filepath.Clean(strings.TrimSpace(rootDir))
	if cleanRoot == "" || cleanRoot == "." || !filepath.IsAbs(cleanRoot) {
		return "", ErrPathOutsideRoot
	}
	resolvedRoot := resolveWithExistingAncestor(cleanRoot)
	trimmedTarget := strings.TrimSpace(target)
	if trimmedTarget == "" || trimmedTarget == "." {
		return resolvedRoot, nil
	}
	candidate := trimmedTarget
	if !filepath.IsAbs(candidate) {
		candidate = filepath.Join(resolvedRoot, candidate)
	}
	resolvedCandidate := resolveWithExistingAncestor(filepath.Clean(candidate))
	rel, err := filepath.Rel(resolvedRoot, resolvedCandidate)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", ErrPathOutsideRoot
	}
	return resolvedCandidate, nil
}

func resolveConnectorLayout(sandboxRoot, userHome string) (*SandboxLayout, func(), error) {
	root := strings.TrimSpace(sandboxRoot)
	var cleanup func()
	if root == "" {
		tmp, err := os.MkdirTemp("", "solir-conn-sbx-*")
		if err != nil {
			return nil, nil, err
		}
		root = tmp
		cleanup = func() {
			if rmErr := os.RemoveAll(tmp); rmErr != nil {
				slog.Debug("connector sandbox cleanup failed", "path", tmp, "err", rmErr)
			}
		}
	}
	layout, err := NewLayout(root)
	if err != nil {
		if cleanup != nil {
			cleanup()
		}
		return nil, nil, err
	}
	return layout, cleanup, nil
}

func RunConnectorCommand(ctx context.Context, cfg ConnectorCommandSpec) (ConnectorExecResult, error) {
	if len(cfg.Argv) == 0 || strings.TrimSpace(cfg.Argv[0]) == "" {
		return ConnectorExecResult{}, errors.New("connector command argv[0] is required")
	}
	workDir, err := ValidateConnectorDirectory(cfg.RootDir, cfg.UserHome)
	if err != nil {
		return ConnectorExecResult{}, err
	}
	binPath, err := exec.LookPath(cfg.Argv[0])
	if err != nil {
		return ConnectorExecResult{}, fmt.Errorf("resolve executable %s: %w", cfg.Argv[0], err)
	}
	layout, cleanupLayout, err := resolveConnectorLayout(cfg.SandboxRoot, cfg.UserHome)
	if err != nil {
		return ConnectorExecResult{}, err
	}
	if cleanupLayout != nil {
		defer cleanupLayout()
	}
	return runPreparedConnectorCommand(ctx, cfg, layout, workDir, binPath)
}

func runPreparedConnectorCommand(
	ctx context.Context,
	cfg ConnectorCommandSpec,
	layout *SandboxLayout,
	workDir string,
	binPath string,
) (ConnectorExecResult, error) {
	driver := cfg.Driver
	if driver == nil {
		driver = NewDefaultDriver()
	}
	timeout := cfg.Timeout
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	sid := strings.TrimSpace(cfg.SessionID)
	if sid == "" {
		sid = "connector-hand"
	}
	prepared, err := driver.Prepare(runCtx, ExecSpec{
		SessionID: sid,
		ProfileID: "default",
		WorkDir:   workDir,
		Binary:    binPath,
		Args:      cfg.Argv[1:],
		Env:       cfg.Env,
		Layout:    layout,
		UserHome:  cfg.UserHome,
		Grants:    []PathGrant{{Path: workDir, Scope: ScopeOnce, Access: AccessReadWrite}},
	})
	if err != nil {
		return ConnectorExecResult{}, err
	}
	if prepared.Cleanup != nil {
		defer prepared.Cleanup()
	}
	var stdoutBuf, stderrBuf bytes.Buffer
	prepared.Cmd.Stdout = &stdoutBuf
	prepared.Cmd.Stderr = &stderrBuf

	runErr := prepared.Cmd.Run()
	return connectorResultFromError(runCtx, runErr, stdoutBuf.String(), stderrBuf.String())
}

func connectorResultFromError(runCtx context.Context, runErr error, stdoutStr, stderrStr string) (ConnectorExecResult, error) {
	res := ConnectorExecResult{
		Stdout:   stdoutStr,
		Stderr:   stderrStr,
		TimedOut: errors.Is(runCtx.Err(), context.DeadlineExceeded),
	}
	if runErr == nil {
		return res, nil
	}
	if exitErr, ok := errors.AsType[*exec.ExitError](runErr); ok {
		res.ExitCode = exitErr.ExitCode()
		return res, nil
	}
	res.ExitCode = -1
	if res.TimedOut {
		return res, nil
	}
	return res, runErr
}
