package tools

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
)

const (
	upgradeScannerInitBufBytes = 64 * 1024
	upgradeScannerMaxBufBytes  = 1024 * 1024
)

var ErrDesktopAppUpgradeUnsupported = errors.New("desktop app bundle cannot be upgraded automatically")

type DesktopAppUpgradeError struct {
	ToolID          string
	ToolName        string
	RuntimeOrigin   string
	ReleaseNotesURL string
}

func (e *DesktopAppUpgradeError) Error() string {
	origin := strings.TrimSpace(e.RuntimeOrigin)
	if origin == "" || origin == "Custom Path" {
		origin = "Desktop app"
	}
	base := fmt.Sprintf("%s is managed by %s; update the Desktop app directly instead of mutating the signed .app bundle", e.ToolName, origin)
	if url := strings.TrimSpace(e.ReleaseNotesURL); url != "" {
		return fmt.Sprintf("%s (release notes: %s)", base, url)
	}
	return base
}

func (e *DesktopAppUpgradeError) Unwrap() error {
	return ErrDesktopAppUpgradeUnsupported
}

type UpgradePlan struct {
	Spec        ToolSpec
	Entry       ToolEntry
	Method      string
	Command     []string
	DisplayCmd  string
	Runnable    bool
	SandboxKind InstallMethodKind
}

type InstallLogFunc func(line string)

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

	runErr := streamCommandOutput(cmd, onLog)
	invalidateVersionProbeCache()
	return runErr
}

func (m *Manager) ResolveUpgradePlan(toolID string) (UpgradePlan, error) {
	sp, ok := m.LookupSpec(toolID)
	if !ok {
		return UpgradePlan{}, fmt.Errorf("unknown tool preset: %s", toolID)
	}
	entry, err := m.findListedEntry(sp.ID)
	if err != nil {
		return UpgradePlan{}, err
	}
	method, cmd, runnable := DetectUpgradeChannel(entry)
	plan := UpgradePlan{
		Spec:     sp,
		Entry:    entry,
		Method:   method,
		Command:  cmd,
		Runnable: runnable,
	}
	if method == UpgradeMethodSandbox || method == UpgradeMethodSandboxInstall {
		preferred := preferredSandboxUpgradeMethod(sp)
		_, installMethod, resolveErr := m.ResolveInstallCommand(sp.ID, preferred)
		if resolveErr != nil {
			return UpgradePlan{}, resolveErr
		}
		plan.SandboxKind = installMethod.Kind
		plan.DisplayCmd = installMethod.Command
		return plan, nil
	}
	if len(cmd) > 0 {
		plan.DisplayCmd = strings.Join(cmd, " ")
	}
	return plan, nil
}

func (m *Manager) Upgrade(ctx context.Context, toolID string, onLog func(line string)) (ToolEntry, error) {
	plan, err := m.ResolveUpgradePlan(toolID)
	if err != nil {
		return ToolEntry{}, err
	}
	if err := m.executeUpgradePlan(ctx, plan, onLog); err != nil {
		return plan.Entry, err
	}
	invalidateVersionProbeCache()
	return m.findListedEntry(plan.Spec.ID)
}

func (m *Manager) executeUpgradePlan(ctx context.Context, plan UpgradePlan, onLog func(line string)) error {
	switch plan.Method {
	case UpgradeMethodDesktopApp:
		return &DesktopAppUpgradeError{
			ToolID:          plan.Spec.ID,
			ToolName:        plan.Spec.Name,
			RuntimeOrigin:   plan.Entry.RuntimeOrigin,
			ReleaseNotesURL: plan.Entry.ReleaseNotesURL,
		}
	case UpgradeMethodSandbox, UpgradeMethodSandboxInstall:
		return m.Install(ctx, plan.Spec.ID, plan.SandboxKind, onLog)
	case UpgradeMethodHomebrew, UpgradeMethodNPM, UpgradeMethodSelfUpdate:
		if !plan.Runnable || len(plan.Command) == 0 {
			return fmt.Errorf("tool %s has no runnable upgrade command", plan.Spec.ID)
		}
		return m.runResolvedUpgradeCommand(ctx, plan.Command, onLog)
	default:
		return fmt.Errorf("tool %s is not installed or has no supported upgrade channel", plan.Spec.ID)
	}
}

func (m *Manager) runResolvedUpgradeCommand(ctx context.Context, argv []string, onLog func(line string)) error {
	binPath, err := m.resolveUpgradeExecutable(argv[0])
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, binPath, argv[1:]...)
	env := append([]string(nil), cmd.Environ()...)
	env = ensureDirInEnvPath(env, filepath.Dir(binPath))
	env = append(env, "AI_AGENT=solir")
	cmd.Env = env
	return streamCommandOutput(cmd, onLog)
}

func (m *Manager) resolveUpgradeExecutable(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("upgrade executable is empty")
	}
	if filepath.IsAbs(trimmed) {
		if !isExecutableFile(trimmed) {
			return "", fmt.Errorf("upgrade executable %q is not executable", trimmed)
		}
		return trimmed, nil
	}
	if found, err := exec.LookPath(trimmed); err == nil && found != "" {
		return found, nil
	}
	if found := findBinaryInDirs(trimmed, m.collectHostSearchDirs()); found != "" {
		return found, nil
	}
	return "", fmt.Errorf("upgrade executable %q not found", trimmed)
}

func streamCommandOutput(cmd *exec.Cmd, onLog func(line string)) error {
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	cmd.Stderr = cmd.Stdout
	if err := cmd.Start(); err != nil {
		return err
	}
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 0, upgradeScannerInitBufBytes), upgradeScannerMaxBufBytes)
	for sc.Scan() {
		if onLog != nil {
			onLog(sc.Text())
		}
	}
	scanErr := sc.Err()
	waitErr := cmd.Wait()
	if waitErr != nil {
		return waitErr
	}
	return scanErr
}

func preferredSandboxUpgradeMethod(sp ToolSpec) InstallMethodKind {
	for _, method := range sp.Methods {
		if method.Kind == MethodOfficialBinary {
			return MethodOfficialBinary
		}
	}
	for _, method := range sp.Methods {
		if method.Kind == MethodNPM {
			return MethodNPM
		}
	}
	return ""
}

func (m *Manager) findListedEntry(toolID string) (ToolEntry, error) {
	for _, entry := range m.List().Tools {
		if entry.ID == toolID {
			return entry, nil
		}
	}
	return ToolEntry{}, fmt.Errorf("unknown tool preset: %s", toolID)
}

func ensureDirInEnvPath(env []string, dir string) []string {
	cleanDir := filepath.Clean(strings.TrimSpace(dir))
	if cleanDir == "" || cleanDir == "." {
		return env
	}
	for i, entry := range env {
		if !strings.HasPrefix(entry, "PATH=") {
			continue
		}
		current := strings.TrimPrefix(entry, "PATH=")
		if slices.Contains(filepath.SplitList(current), cleanDir) {
			return env
		}
		env[i] = "PATH=" + cleanDir + string(os.PathListSeparator) + current
		return env
	}
	return append(env, "PATH="+cleanDir)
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
