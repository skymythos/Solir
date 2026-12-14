package tools

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// InstallLogFunc receives real-time output lines while a standard CLI installation executes.
type InstallLogFunc func(line string)

// ResolveInstallCommand selects the requested (or highest-priority available) standard install command.
func (m *Manager) ResolveInstallCommand(toolID string, preferred InstallMethodKind) (ToolSpec, InstallMethod, error) {
	sp, ok := m.LookupSpec(toolID)
	if !ok {
		return ToolSpec{}, InstallMethod{}, fmt.Errorf("unknown tool preset: %s", toolID)
	}
	if len(sp.Methods) == 0 {
		return ToolSpec{}, InstallMethod{}, fmt.Errorf("tool %s has no automated install method", toolID)
	}
	selected := m.pickInstallMethod(sp, preferred)
	selected.Command = strings.TrimSpace(selected.Command)
	if selected.Command == "" {
		return ToolSpec{}, InstallMethod{}, errors.New("install command is empty")
	}
	return sp, selected, nil
}

func (m *Manager) pickInstallMethod(sp ToolSpec, preferred InstallMethodKind) InstallMethod {
	if preferred != "" {
		for _, method := range sp.Methods {
			if method.Kind == preferred {
				return method
			}
		}
	}
	listed := m.List()
	for _, entry := range listed.Tools {
		if entry.ID != sp.ID {
			continue
		}
		for _, method := range entry.InstallMethods {
			if method.Available {
				return method
			}
		}
	}
	return sp.Methods[0]
}

// Install executes a standard install command (after caller has verified Clef approval)
// and streams combined stdout/stderr lines via onLog.
func (m *Manager) Install(
	ctx context.Context,
	toolID string,
	preferred InstallMethodKind,
	onLog InstallLogFunc,
) error {
	_, method, err := m.ResolveInstallCommand(toolID, preferred)
	if err != nil {
		return err
	}

	layout, err := m.policy.Layout()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(layout.BinDir(), 0o700); err != nil {
		return fmt.Errorf("create sandbox bin dir: %w", err)
	}
	snap := m.policy.Snapshot()
	profileHome := layout.ProfileHome(snap.ActiveProfileID)
	if err := os.MkdirAll(profileHome, 0o700); err != nil {
		return fmt.Errorf("create sandbox profile home: %w", err)
	}

	cmd := exec.CommandContext(ctx, "/bin/sh", "-lc", method.Command)
	env := append([]string(nil), cmd.Environ()...)
	if method.Kind == MethodOfficialBinary && strings.EqualFold(strings.TrimSpace(toolID), "agy") {
		env = replaceEnvVar(env, "HOME", profileHome)
	}
	env = append(env,
		"AI_AGENT=solir",
		"SOLIR_SANDBOX_BIN="+layout.BinDir(),
		"NPM_CONFIG_PREFIX="+filepath.Dir(layout.BinDir()),
	)
	cmd.Env = env

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	cmd.Stderr = cmd.Stdout
	if err := cmd.Start(); err != nil {
		return err
	}

	sc := bufio.NewScanner(stdout)
	for sc.Scan() {
		if onLog != nil {
			onLog(sc.Text())
		}
	}
	return cmd.Wait()
}

func replaceEnvVar(env []string, key, value string) []string {
	prefix := key + "="
	out := make([]string, 0, len(env)+1)
	replaced := false
	for _, entry := range env {
		if strings.HasPrefix(entry, prefix) {
			if !replaced {
				out = append(out, prefix+value)
				replaced = true
			}
			continue
		}
		out = append(out, entry)
	}
	if !replaced {
		out = append(out, prefix+value)
	}
	return out
}
