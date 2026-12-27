package sandbox

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

func (m *PTYManager) parseSpawnInput(in PtySpawnInput) (parsedPTYSpawn, error) {
	profile, err := normalizePtyProfile(in.Profile)
	if err != nil {
		return parsedPTYSpawn{}, err
	}
	sessionID, err := m.normalizeSessionID(in.SessionID)
	if err != nil {
		return parsedPTYSpawn{}, err
	}
	cwd, err := m.resolveAndValidateCwd(in.Cwd, profile)
	if err != nil {
		return parsedPTYSpawn{}, err
	}
	linked := in.Source.Key != ""
	if linked && (in.Source.OwnerID == "" || profile != PtyProfileSandboxed || cwd != in.Cwd || in.Shell != "" || len(in.Args) != 0) {
		return parsedPTYSpawn{}, ErrPTYWriteDenied
	}
	shell, err := resolveShellBinary(in.Shell, profile)
	if err != nil {
		return parsedPTYSpawn{}, err
	}
	return parsedPTYSpawn{
		linked:    linked,
		sessionID: sessionID,
		projectID: strings.TrimSpace(in.ProjectID),
		cwd:       cwd,
		profile:   profile,
		cols:      ClampPTYDimension(uint32(in.Cols), defaultPTYCols),
		rows:      ClampPTYDimension(uint32(in.Rows), defaultPTYRows),
		shell:     shell,
		args:      append([]string(nil), in.Args...),
	}, nil
}

func normalizePtyProfile(p PtyProfile) (PtyProfile, error) {
	switch p {
	case "", PtyProfileSandboxed:
		return PtyProfileSandboxed, nil
	case PtyProfileHostShell:
		return PtyProfileHostShell, nil
	default:
		return "", fmt.Errorf("invalid pty profile %q", p)
	}
}

func (m *PTYManager) normalizeSessionID(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fmt.Sprintf("pty-%d-%d", time.Now().UTC().UnixNano(), m.seq.Add(1)), nil
	}
	if strings.ContainsAny(trimmed, "/\\\x00\r\n") || strings.Contains(trimmed, "..") {
		return "", errors.New("invalid pty session_id")
	}
	return trimmed, nil
}

func (m *PTYManager) resolveAndValidateCwd(raw string, profile PtyProfile) (string, error) {
	candidate := strings.TrimSpace(raw)
	if candidate == "" {
		candidate = m.defaultCwd(profile)
	}
	if strings.ContainsAny(candidate, "\x00\r\n") {
		return "", errors.New("cwd cannot contain control characters")
	}
	expanded := filepath.Clean(expandHome(candidate, m.userHome))
	if profile == PtyProfileSandboxed {
		if err := ValidateGrantPath(expanded, m.userHome); err != nil {
			return "", err
		}
	}
	info, err := os.Stat(expanded)
	if err != nil {
		return "", fmt.Errorf("invalid pty cwd: %w", err)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("invalid pty cwd: %s is not a directory", expanded)
	}
	return expanded, nil
}

func (m *PTYManager) defaultCwd(profile PtyProfile) string {
	if profile == PtyProfileSandboxed && m.policy != nil {
		if layout, err := m.policy.Layout(); err == nil {
			return layout.ProfileHome(m.policy.Snapshot().ActiveProfileID)
		}
	}
	if strings.TrimSpace(m.userHome) != "" {
		return m.userHome
	}
	return os.TempDir()
}

func resolveShellBinary(raw string, profile PtyProfile) (string, error) {
	candidate := strings.TrimSpace(raw)
	if candidate == "" {
		candidate = defaultShellForProfile(profile)
	}
	if strings.ContainsAny(candidate, "\x00\r\n") {
		return "", errors.New("shell cannot contain control characters")
	}
	resolved, err := exec.LookPath(candidate)
	if err != nil {
		return "", fmt.Errorf("invalid shell binary %q: %w", candidate, err)
	}
	return resolved, nil
}

func defaultShellForProfile(profile PtyProfile) string {
	if profile == PtyProfileHostShell {
		if envShell := strings.TrimSpace(os.Getenv("SHELL")); envShell != "" {
			return envShell
		}
	}
	if runtime.GOOS == "darwin" {
		if _, err := os.Stat("/bin/zsh"); err == nil {
			return "/bin/zsh"
		}
	}
	return "/bin/sh"
}

func (m *PTYManager) prepareCommand(ctx context.Context, spec parsedPTYSpawn) (*PreparedCmd, bool, error) {
	if spec.profile == PtyProfileHostShell {
		cmd := exec.CommandContext(ctx, spec.shell, spec.args...)
		cmd.Dir = spec.cwd
		cmd.Env = buildHostShellEnv()
		return &PreparedCmd{Cmd: cmd, Cleanup: func() {}}, false, nil
	}
	if m.policy == nil {
		return nil, false, errors.New("sandbox policy store is required for sandboxed pty")
	}
	layout, err := m.policy.Layout()
	if err != nil {
		return nil, false, err
	}
	snap := m.policy.Snapshot()
	proxyURL := ""
	if m.proxyURL != nil {
		proxyURL = m.proxyURL()
	}
	prepared, err := m.driver.Prepare(ctx, ExecSpec{
		linkedPTY: spec.linked,
		SessionID: "pty-" + spec.sessionID,
		ProfileID: "pty-" + spec.sessionID,
		WorkDir:   spec.cwd,
		Binary:    spec.shell,
		Args:      spec.args,
		Env: map[string]string{
			"TERM":               "xterm-256color",
			"SOLIR_PTY_PROFILE":  string(PtyProfileSandboxed),
			"SOLIR_PTY_SESSION":  spec.sessionID,
			"SOLIR_SANDBOX_AUTO": fmt.Sprintf("%t", snap.SandboxAutoAllow),
		},
		Layout:   layout,
		UserHome: m.userHome,
		ProxyURL: proxyURL,
	})
	if err != nil {
		return nil, false, err
	}
	return prepared, snap.SandboxAutoAllow, nil
}

func buildHostShellEnv() []string {
	env := os.Environ()
	hasTerm := false
	for _, entry := range env {
		if strings.HasPrefix(entry, "TERM=") {
			hasTerm = true
			break
		}
	}
	if !hasTerm {
		env = append(env, "TERM=xterm-256color")
	}
	return append(env, "SOLIR_PTY_PROFILE="+string(PtyProfileHostShell))
}
