//go:build windows

package sandbox

import (
	"context"
	"os/exec"
)

type windowsSandboxDriver struct{}

func newPlatformDriver() Driver {
	return &windowsSandboxDriver{}
}

func (d *windowsSandboxDriver) Kind() DriverKind {
	return DriverOSNative
}

func (d *windowsSandboxDriver) Prepare(ctx context.Context, spec ExecSpec) (*PreparedCmd, error) {
	if spec.linkedPTY {
		return nil, ErrPTYIsolation
	}
	if spec.offline {
		return nil, ErrOfflineUnavailable
	}
	profileHome, cfgDir, tmpDir, err := prepareSessionDirs(spec)
	if err != nil {
		return nil, err
	}
	cmd := exec.CommandContext(ctx, spec.Binary, spec.Args...)
	if spec.WorkDir != "" {
		cmd.Dir = spec.WorkDir
	}
	cmd.Env = buildSandboxEnv(spec, profileHome, cfgDir, tmpDir)
	return &PreparedCmd{Cmd: cmd, Cleanup: func() {}}, nil
}
