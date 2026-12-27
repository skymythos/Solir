package remote

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func defaultKnownHostsPath(solirHome, userHome string) (string, error) {
	if userHome != "" {
		return filepath.Join(userHome, ".ssh", "known_hosts"), nil
	}
	if solirHome != "" {
		return filepath.Join(solirHome, "meta", "known_hosts"), nil
	}
	return "", errors.New("known_hosts_path is required")
}

func (m *Manager) List() []*clefpb.SshHostProfile {
	if m == nil {
		return nil
	}
	m.mu.RLock()
	out := make([]*clefpb.SshHostProfile, 0, len(m.hosts))
	for _, host := range m.hosts {
		out = append(out, proto.CloneOf(host))
	}
	m.mu.RUnlock()

	slices.SortFunc(out, compareHostProfiles)
	return out
}

func (m *Manager) prepareTunnel(ctx context.Context, profile *clefpb.SshHostProfile) (*preparedTunnel, error) {
	valid, err := ValidateHostProfile(profile)
	if err != nil {
		return nil, err
	}
	knownHostsPath, err := m.resolveKnownHostsPath(valid)
	if err != nil {
		return nil, err
	}
	if err := ensureKnownHostsFileExists(knownHostsPath); err != nil {
		return nil, err
	}
	runDir := filepath.Join(m.solirHome, "run")
	if err := os.MkdirAll(runDir, 0o700); err != nil {
		return nil, fmt.Errorf("create ssh tunnel run dir: %w", err)
	}
	localSocket := filepath.Join(runDir, fmt.Sprintf("ssh-%s.sock", sanitizeHostIDSegment(valid.GetId())))
	if err := removeSocketIfPresent(localSocket); err != nil {
		return nil, fmt.Errorf("remove stale tunnel socket: %w", err)
	}
	staged, err := stageProtectedSSHCreds(runDir, valid.GetId(), m.userHome, knownHostsPath, valid.GetIdentityPath())
	if err != nil {
		return nil, err
	}
	valid.KnownHostsPath = staged.knownHostsPath
	valid.IdentityPath = staged.identityPath
	args, err := BuildSSHTunnelArgs(valid, localSocket)
	if err != nil {
		staged.cleanup()
		return nil, err
	}
	layout, err := m.resolveLayout()
	if err != nil {
		staged.cleanup()
		return nil, err
	}
	prep, err := m.startTunnelCommand(ctx, valid, layout, runDir, staged.knownHostsPath, localSocket, args)
	if err != nil {
		staged.cleanup()
		return nil, err
	}
	baseCleanup := prep.cleanup
	prep.cleanup = func() {
		if baseCleanup != nil {
			baseCleanup()
		}
		staged.cleanup()
	}
	return prep, nil
}

func (m *Manager) startTunnelCommand(
	ctx context.Context,
	profile *clefpb.SshHostProfile,
	layout *sandbox.SandboxLayout,
	runDir, knownHostsPath, localSocket string,
	args []string,
) (*preparedTunnel, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	tunnelCtx, cancel := context.WithCancel(context.Background())
	spec := sandbox.ExecSpec{
		SessionID:    "ssh-" + sanitizeHostIDSegment(profile.GetId()),
		ProfileID:    "default",
		Binary:       m.sshBinary,
		Args:         args,
		AllowDirect:  true,
		TunnelSocket: localSocket,
		Layout:       layout,
		UserHome:     m.userHome,
		Grants:       buildSSHGrants(runDir, knownHostsPath, profile.GetIdentityPath(), m.userHome),
	}
	prepared, err := m.driver.Prepare(tunnelCtx, spec)
	if err != nil {
		cancel()
		return nil, fmt.Errorf("prepare ssh tunnel: %w", err)
	}
	if prepared == nil || prepared.Cmd == nil {
		cancel()
		if prepared != nil && prepared.Cleanup != nil {
			prepared.Cleanup()
		}
		return nil, errors.New("sandbox driver returned empty command")
	}
	if err := ctx.Err(); err != nil {
		cancel()
		if prepared.Cleanup != nil {
			prepared.Cleanup()
		}
		return nil, err
	}
	stderrBuf := sandbox.NewOutputBuffer(maxStderrBytes)
	prepared.Cmd.Stderr = stderrBuf
	if err := prepared.Cmd.Start(); err != nil {
		cancel()
		if prepared.Cleanup != nil {
			prepared.Cleanup()
		}
		return nil, fmt.Errorf("start ssh tunnel: %w", err)
	}
	return &preparedTunnel{
		tunnel: &activeTunnel{
			hostID:      profile.GetId(),
			localSocket: localSocket,
			cancel:      cancel,
			done:        make(chan struct{}),
		},
		waitFn:  prepared.Cmd.Wait,
		cleanup: prepared.Cleanup,
		stderr:  stderrBuf,
	}, nil
}

func (m *Manager) resolveKnownHostsPath(profile *clefpb.SshHostProfile) (string, error) {
	if profile.GetKnownHostsPath() != "" {
		return profile.GetKnownHostsPath(), nil
	}
	return defaultKnownHostsPath(m.solirHome, m.userHome)
}

func (m *Manager) resolveLayout() (*sandbox.SandboxLayout, error) {
	if m.layout != nil {
		return m.layout, nil
	}
	return sandbox.NewLayout(filepath.Join(m.solirHome, "sandbox"))
}

func ensureKnownHostsFileExists(path string) error {
	if err := validateKnownHostsPath(path); err != nil {
		return err
	}
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("strict known_hosts file missing (%s): %w", path, err)
	}
	if info.IsDir() {
		return fmt.Errorf("strict known_hosts path %q is a directory", path)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("strict known_hosts path %q must be a regular file", path)
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err == nil && filepath.Clean(resolved) == "/dev/null" {
		return errors.New("known_hosts_path cannot disable host key verification")
	}
	return nil
}

func buildSSHGrants(runDir, knownHostsPath, identityPath, userHome string) []sandbox.PathGrant {
	grants := []sandbox.PathGrant{
		{Path: runDir, Access: sandbox.AccessReadWrite, Scope: sandbox.ScopeOnce},
	}
	if knownHostsPath != "" && sandbox.ValidateGrantPath(knownHostsPath, userHome) == nil {
		grants = append(grants, sandbox.PathGrant{
			Path:   knownHostsPath,
			Access: sandbox.AccessReadOnly,
			Scope:  sandbox.ScopeOnce,
		})
	}
	if identityPath != "" && sandbox.ValidateGrantPath(identityPath, userHome) == nil {
		grants = append(grants, sandbox.PathGrant{
			Path:   identityPath,
			Access: sandbox.AccessReadOnly,
			Scope:  sandbox.ScopeOnce,
		})
	}
	return grants
}
