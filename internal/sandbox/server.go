package sandbox

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var ErrOfflineUnavailable = errors.New("offline process isolation is unavailable")

type OfflineTool struct {
	Driver         Driver
	UserHome       string
	WorkDir        string
	Binary         string
	Args           []string
	RuntimePaths   []string
	PrepareRuntime func(tempDir string) error
	Env            map[string]string
}

type OfflineProcess struct {
	Input  io.WriteCloser
	Output io.ReadCloser
	cancel context.CancelFunc
	done   chan struct{}
	result error
}

func (p *OfflineProcess) Done() <-chan struct{} { return p.done }

func (p *OfflineProcess) Wait() error {
	<-p.done
	return p.result
}

func (p *OfflineProcess) Close() {
	p.cancel()
	if err := p.Output.Close(); err != nil && !errors.Is(err, os.ErrClosed) {
		slog.Debug("close offline output", "err", err)
	}
	<-p.done
}

func StartOffline(ctx context.Context, tool OfflineTool) (*OfflineProcess, error) {
	if tool.Driver == nil || !filepath.IsAbs(tool.Binary) || tool.UserHome == "" {
		return nil, ErrOfflineUnavailable
	}
	root, err := os.MkdirTemp("", "solir-offline-")
	if err != nil {
		return nil, err
	}
	proc, err := prepareOffline(ctx, tool, root)
	if err != nil {
		return nil, errors.Join(err, os.RemoveAll(root))
	}
	return proc, nil
}

func prepareOffline(ctx context.Context, tool OfflineTool, root string) (*OfflineProcess, error) {
	spec, err := tool.spec(root)
	if err != nil {
		return nil, err
	}
	lifetime, cancel := context.WithCancel(ctx)
	prepared, err := tool.Driver.Prepare(lifetime, spec)
	if err != nil {
		cancel()
		return nil, err
	}
	proc, err := runOffline(prepared, cancel, root)
	if err != nil {
		cancel()
		if prepared != nil && prepared.Cleanup != nil {
			prepared.Cleanup()
		}
		return nil, err
	}
	return proc, nil
}

func (tool OfflineTool) spec(root string) (ExecSpec, error) {
	layout, err := NewLayout(root)
	if err != nil {
		return ExecSpec{}, err
	}
	if tool.WorkDir == "" {
		tool.WorkDir = layout.ProfileHome("default")
	}
	if !filepath.IsAbs(tool.WorkDir) {
		return ExecSpec{}, ErrOfflineUnavailable
	}
	for _, path := range []string{tool.WorkDir, tool.Binary} {
		if err := ValidateGrantPath(path, tool.UserHome); err != nil {
			return ExecSpec{}, err
		}
	}
	grants := make([]PathGrant, 0, len(tool.RuntimePaths))
	for _, path := range tool.RuntimePaths {
		if !filepath.IsAbs(path) || ValidateGrantPath(path, tool.UserHome) != nil {
			return ExecSpec{}, ErrOfflineUnavailable
		}
		grants = append(grants, PathGrant{Path: path, Access: AccessReadOnly, Scope: ScopeOnce})
	}
	if tool.PrepareRuntime != nil {
		_, tmpDir, _, err := layout.EnsureSessionDirs("stdio")
		if err != nil {
			return ExecSpec{}, err
		}
		if err := tool.PrepareRuntime(tmpDir); err != nil {
			return ExecSpec{}, err
		}
	}
	env := map[string]string{"PATH": strings.Join([]string{"/usr/bin", "/bin", "/usr/sbin", "/sbin"}, string(os.PathListSeparator))}
	maps.Copy(env, tool.Env)
	return ExecSpec{offline: true, SessionID: "stdio", ProfileID: "default", Layout: layout, UserHome: tool.UserHome, WorkDir: tool.WorkDir, ReadOnlyWorkDir: true, Binary: tool.Binary, Args: tool.Args, Env: env, Grants: grants}, nil
}

func runOffline(prepared *PreparedCmd, cancel context.CancelFunc, root string) (*OfflineProcess, error) {
	if prepared == nil || !prepared.offline || prepared.Cmd == nil {
		return nil, ErrOfflineUnavailable
	}
	cmd := prepared.Cmd
	isolateOfflineProcess(prepared)
	cmd.WaitDelay = time.Second
	input, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, writer, err := os.Pipe()
	if err != nil {
		return nil, errors.Join(err, input.Close())
	}
	cmd.Stdout = writer
	if err := cmd.Start(); err != nil {
		return nil, errors.Join(err, input.Close(), out.Close(), writer.Close())
	}
	if err := writer.Close(); err != nil {
		slog.Warn("close offline pipe writer", "err", err)
	}
	proc := &OfflineProcess{Input: input, Output: out, cancel: cancel, done: make(chan struct{})}
	go proc.reap(prepared, root)
	return proc, nil
}

func (p *OfflineProcess) reap(prepared *PreparedCmd, root string) {
	defer close(p.done)
	defer p.cancel()
	p.result = prepared.Cmd.Wait()
	killProcessGroup(prepared.Cmd.Process.Pid)
	if prepared.Cleanup != nil {
		prepared.Cleanup()
	}
	if err := os.RemoveAll(root); err != nil {
		slog.Warn("clean up offline workspace", "err", err)
		p.result = errors.Join(p.result, err)
	}
}
