package sandbox

import (
	"context"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
)

// DriverKind identifies the sandbox isolation backend.
type DriverKind string

const (
	DriverOSNative DriverKind = "os_native"
	DriverMicroVM  DriverKind = "microvm_reserved"
)

type ExecSpec struct {
	linkedPTY         bool
	offline           bool
	SessionID         string
	ProfileID         string
	WorkDir           string
	ReadOnlyWorkDir   bool
	Binary            string
	Args              []string
	Env               map[string]string
	EnvUnset          []string
	Layout            *SandboxLayout
	UserHome          string
	Grants            []PathGrant
	ProxyURL          string
	ProxyPort         int
	AllowDirect       bool
	TunnelSocket      string
	ComputerUseSocket string
	ComputerUseBinary string
	CoordinatorSocket string
	CoordinatorBinary string
}

// PreparedCmd wraps an *exec.Cmd and a cleanup function for ephemeral sandbox policy files.
type PreparedCmd struct {
	offline bool
	Cmd     *exec.Cmd
	Cleanup func()
}

// Driver constructs OS-isolated child processes with isolated HOME and scoped external PathGrants.
type Driver interface {
	Kind() DriverKind
	Prepare(ctx context.Context, spec ExecSpec) (*PreparedCmd, error)
}

// NewDefaultDriver returns the platform's OS-native sandbox driver.
func NewDefaultDriver() Driver {
	return newPlatformDriver()
}

func prepareSessionDirs(spec ExecSpec) (string, string, string, error) {
	if spec.Layout == nil {
		return "", "", "", fmt.Errorf("sandbox layout is required")
	}
	home := spec.Layout.ProfileHome(spec.ProfileID)
	if err := os.MkdirAll(home, 0o700); err != nil {
		return "", "", "", err
	}
	config, temp, _, err := spec.Layout.EnsureSessionDirs(spec.SessionID)
	if err != nil {
		return "", "", "", err
	}
	return home, config, temp, nil
}

func buildSandboxEnv(spec ExecSpec, profileHome, configDir, tmpDir string) []string {
	base := make(map[string]string)
	for _, k := range []string{"PATH", "LANG", "LC_ALL", "LC_CTYPE", "LC_MESSAGES", "TZ", "TERM", "COLORTERM", "COLUMNS", "LINES", "SHELL", "USER", "LOGNAME", "NO_COLOR", "FORCE_COLOR"} {
		if v, ok := os.LookupEnv(k); ok {
			base[k] = v
		}
	}
	base["HOME"] = profileHome
	base["USERPROFILE"] = profileHome
	base["XDG_CONFIG_HOME"] = filepath.Join(profileHome, ".config")
	base["XDG_DATA_HOME"] = filepath.Join(profileHome, ".local", "share")
	base["XDG_STATE_HOME"] = filepath.Join(profileHome, ".local", "state")
	base["XDG_CACHE_HOME"] = filepath.Join(profileHome, ".cache")
	base["XDG_RUNTIME_DIR"] = tmpDir
	base["TMPDIR"] = tmpDir
	base["TEMP"] = tmpDir
	base["TMP"] = tmpDir
	base["TMPPREFIX"] = filepath.Join(tmpDir, "zsh")
	base["CLAUDE_CODE_TMPDIR"] = tmpDir
	base["CLAUDE_TMPDIR"] = tmpDir
	base["SOLIR_SANDBOX_ROOT"] = spec.Layout.Root
	base["SOLIR_SESSION_CONFIG_DIR"] = configDir
	base["AI_AGENT"] = "solir"
	var frontDirs []string
	if spec.Layout != nil {
		frontDirs = append(frontDirs, spec.Layout.BinDir())
	}
	if !spec.offline {
		frontDirs = append(frontDirs, BinaryCompanionBinDirs(spec.Binary)...)
	}
	base["PATH"] = BuildCommandPath(frontDirs, base["PATH"], spec.UserHome, !spec.offline)
	applyHostToolchainEnv(base, spec, profileHome)
	if spec.ProxyURL != "" {
		base["HTTP_PROXY"] = spec.ProxyURL
		base["HTTPS_PROXY"] = spec.ProxyURL
		base["http_proxy"] = spec.ProxyURL
		base["https_proxy"] = spec.ProxyURL
		base["NO_PROXY"] = "127.0.0.1,localhost"
	}
	for _, k := range spec.EnvUnset {
		delete(base, k)
	}
	maps.Copy(base, spec.Env)
	out := make([]string, 0, len(base))
	for k, v := range base {
		out = append(out, fmt.Sprintf("%s=%s", k, v))
	}
	return out
}
