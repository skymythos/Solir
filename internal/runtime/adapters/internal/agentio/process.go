package agentio

import (
	"context"
	"fmt"
	"io"
	"log/slog"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type Driver interface {
	Prepare(context.Context, sandbox.ExecSpec) (*sandbox.PreparedCmd, error)
}

type Spec = sandbox.ExecSpec

type Process struct {
	prepared       *sandbox.PreparedCmd
	Stdin          io.WriteCloser
	Stdout, Stderr io.ReadCloser
}

func Start(ctx context.Context, driver Driver, spec Spec, name string) (*Process, error) {
	prepared, err := driver.Prepare(ctx, spec)
	if err != nil {
		return nil, fmt.Errorf("prepare %s: %w", name, err)
	}
	stdin, stdout, stderr, err := openCommandPipes(prepared)
	if err != nil {
		runCleanup(prepared)
		return nil, err
	}
	if err = prepared.Cmd.Start(); err != nil {
		Close(stdin, name+" stdin")
		Close(stdout, name+" stdout")
		Close(stderr, name+" stderr")
		runCleanup(prepared)
		return nil, fmt.Errorf("start %s: %w", name, err)
	}
	return &Process{prepared: prepared, Stdin: stdin, Stdout: stdout, Stderr: stderr}, nil
}

func (p *Process) Cleanup()    { runCleanup(p.prepared) }
func (p *Process) Wait() error { return p.prepared.Cmd.Wait() }
func (p *Process) Drain() {
	Close(p.Stdout, "worker stdout")
	Close(p.Stderr, "worker stderr")
	if err := p.Wait(); err != nil {
		slog.Debug("adapter process drained after cancellation", "err", err)
	}
}

func openCommandPipes(prepared *sandbox.PreparedCmd) (io.WriteCloser, io.ReadCloser, io.ReadCloser, error) {
	stdin, err := prepared.Cmd.StdinPipe()
	if err != nil {
		return nil, nil, nil, fmt.Errorf("open stdin pipe: %w", err)
	}
	stdout, err := prepared.Cmd.StdoutPipe()
	if err != nil {
		Close(stdin, "stdin")
		return nil, nil, nil, fmt.Errorf("open stdout pipe: %w", err)
	}
	stderr, err := prepared.Cmd.StderrPipe()
	if err != nil {
		Close(stdin, "stdin")
		Close(stdout, "stdout")
		return nil, nil, nil, fmt.Errorf("open stderr pipe: %w", err)
	}
	return stdin, stdout, stderr, nil
}
