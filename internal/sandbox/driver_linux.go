//go:build linux

package sandbox

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
)

type linuxBwrapDriver struct{}

func newPlatformDriver() Driver {
	return &linuxBwrapDriver{}
}

func (d *linuxBwrapDriver) Kind() DriverKind {
	return DriverOSNative
}

func (d *linuxBwrapDriver) Prepare(ctx context.Context, spec ExecSpec) (*PreparedCmd, error) {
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

	bwrapPath, err := exec.LookPath("bwrap")
	if spec.linkedPTY && err != nil {
		return nil, ErrPTYIsolation
	}
	if spec.offline && err != nil {
		return nil, ErrOfflineUnavailable
	}
	var cmd *exec.Cmd
	if err == nil {
		args := buildBwrapArgs(spec, profileHome, tmpDir)
		cmd = exec.CommandContext(ctx, bwrapPath, args...)
	} else {
		cmd = exec.CommandContext(ctx, spec.Binary, spec.Args...)
	}
	if spec.WorkDir != "" {
		cmd.Dir = spec.WorkDir
	}
	cmd.Env = buildSandboxEnv(spec, profileHome, cfgDir, tmpDir)
	return &PreparedCmd{offline: spec.offline, Cmd: cmd, Cleanup: func() {}}, nil
}

func buildBwrapArgs(spec ExecSpec, profileHome, tmpDir string) []string {
	args := []string{
		"--ro-bind", "/usr", "/usr",
		"--ro-bind", "/bin", "/bin",
		"--ro-bind", "/lib", "/lib",
		"--dev", "/dev",
		"--proc", "/proc",
	}
	if spec.offline {
		args = append(args, "--die-with-parent", "--unshare-all", "--new-session", "--ro-bind-try", "/lib64", "/lib64", "--ro-bind", spec.Binary, spec.Binary)
	}
	if spec.WorkDir != "" {
		workDirFlag := "--bind"
		if spec.ReadOnlyWorkDir {
			workDirFlag = "--ro-bind"
		}
		args = append(args, workDirFlag, spec.WorkDir, spec.WorkDir)
	}
	if spec.linkedPTY {
		bin, session := spec.Layout.BinDir(), filepath.Dir(tmpDir)
		args = append(args, "--die-with-parent", "--unshare-pid", "--unshare-ipc", "--unshare-uts",
			"--ro-bind-try", "/lib64", "/lib64", "--ro-bind", bin, bin, "--bind", session, session)
	}
	if !spec.linkedPTY {
		args = append(args, "--bind", spec.Layout.Root, spec.Layout.Root)
	}
	args = append(args, "--bind", profileHome, profileHome, "--bind", tmpDir, tmpDir)
	if spec.CoordinatorSocket != "" && spec.CoordinatorBinary != "" {
		args = append(args,
			"--ro-bind", spec.CoordinatorBinary, spec.CoordinatorBinary,
			"--bind", spec.CoordinatorSocket, spec.CoordinatorSocket,
		)
	}
	for _, g := range spec.Grants {
		if g.Scope == ScopeDeny || g.Path == "" {
			continue
		}
		if g.Access == AccessReadWrite {
			args = append(args, "--bind", g.Path, g.Path)
		} else {
			args = append(args, "--ro-bind", g.Path, g.Path)
		}
	}
	args = append(args, "--", spec.Binary)
	args = append(args, spec.Args...)
	return args
}
