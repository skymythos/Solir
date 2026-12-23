//go:build windows

package sandbox

import (
	"context"
	"fmt"
	"os"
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
	if spec.Layout == nil {
		return nil, fmt.Errorf("sandbox layout is required")
	}
	profileHome := spec.Layout.ProfileHome(spec.ProfileID)
	if err := os.MkdirAll(profileHome, 0o700); err != nil {
		return nil, err
	}
	cfgDir, tmpDir, _, err := spec.Layout.EnsureSessionDirs(spec.SessionID)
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
