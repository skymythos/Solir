package sandbox

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// DefaultSandboxRoot returns the OS-standard application data sandbox directory.
func DefaultSandboxRoot(userHome string) string {
	switch runtime.GOOS {
	case "darwin":
		return filepath.Join(userHome, "Library", "Application Support", "Solir", "sandbox")
	case "windows":
		if localAppData := strings.TrimSpace(os.Getenv("LOCALAPPDATA")); localAppData != "" {
			return filepath.Join(localAppData, "Solir", "sandbox")
		}
		return filepath.Join(userHome, "AppData", "Local", "Solir", "sandbox")
	default:
		if xdg := strings.TrimSpace(os.Getenv("XDG_DATA_HOME")); xdg != "" {
			return filepath.Join(xdg, "solir", "sandbox")
		}
		return filepath.Join(userHome, ".local", "share", "solir", "sandbox")
	}
}

// SandboxLayout manages the 3-layer isolated directory tree under <SandboxRoot>:
//   - bin/                  : Solir-managed CLI binaries
//   - profiles/<id>/home/   : Isolated virtual HOME / XDG_* per profile
//   - sessions/<id>/        : Per-session ephemeral config, tmp, and artifacts
type SandboxLayout struct {
	runtimeHome string
	Root        string
}

// NewLayout initializes a SandboxLayout and creates its base folders (0700).
func NewLayout(root string) (*SandboxLayout, error) {
	clean := filepath.Clean(strings.TrimSpace(root))
	if clean == "" || clean == "." || clean == "/" {
		return nil, errors.New("sandbox root path is invalid")
	}
	l := &SandboxLayout{Root: clean}
	for _, sub := range []string{l.BinDir(), l.ProfileHome("default"), filepath.Join(clean, "sessions")} {
		if err := os.MkdirAll(sub, 0o700); err != nil {
			return nil, fmt.Errorf("create sandbox dir %s: %w", sub, err)
		}
	}
	return l, nil
}

// BinDir returns `<Root>/bin`.
func (l *SandboxLayout) BinDir() string {
	return filepath.Join(l.Root, "bin")
}

// ProfileHome returns `<Root>/profiles/<profileID>/home`.
func (l *SandboxLayout) ProfileHome(profileID string) string {
	id := sanitizeSegment(profileID, "default")
	name := l.runtimeHome
	if name == "" {
		name = "home"
	}
	return filepath.Join(l.Root, "profiles", id, name)
}

// SessionDir returns `<Root>/sessions/<sessionID>` and creates config/tmp/artifacts subdirs.
func (l *SandboxLayout) EnsureSessionDirs(sessionID string) (configDir, tmpDir, artifactsDir string, err error) {
	id := sanitizeSegment(sessionID, "default")
	base := filepath.Join(l.Root, "sessions", id)
	configDir = filepath.Join(base, "config")
	tmpDir = filepath.Join(base, "tmp")
	artifactsDir = filepath.Join(base, "artifacts")
	for _, d := range []string{configDir, tmpDir, artifactsDir} {
		if err = os.MkdirAll(d, 0o700); err != nil {
			return "", "", "", err
		}
	}
	return configDir, tmpDir, artifactsDir, nil
}

func (l *SandboxLayout) RemoveSession(sessionID string) error {
	id := sanitizeSegment(sessionID, "")
	if id == "" {
		return nil
	}
	return os.RemoveAll(filepath.Join(l.Root, "sessions", id))
}

func (l *SandboxLayout) RemoveProfile(profileID string) error {
	if l == nil || strings.TrimSpace(l.Root) == "" {
		return errors.New("sandbox layout is invalid")
	}
	id, err := validateProfileID(profileID)
	if err != nil {
		return err
	}
	if id == "default" {
		return errors.New("cannot remove default profile")
	}
	return os.RemoveAll(filepath.Join(l.Root, "profiles", id))
}

func (l *SandboxLayout) ForTool(toolID string) *SandboxLayout {
	if toolID != "agy" || runtime.GOOS != "darwin" {
		return l
	}
	return &SandboxLayout{Root: l.Root, runtimeHome: "agy"}
}

func SupportedAuthTools() []string {
	return []string{"claude", "codex", "agy", "gemini", "qwen"}
}

func HasAuthSpecForTool(toolID string) bool {
	return len(authFilesForTool(toolID)) > 0 || hasKeychainAuthForTool(toolID)
}

func (l *SandboxLayout) HasProfileAuthFile(profileID, toolID string) bool {
	if l == nil || strings.TrimSpace(l.Root) == "" || strings.TrimSpace(toolID) == "" {
		return false
	}
	id, err := validateProfileID(profileID)
	if err != nil {
		return false
	}
	profileHome := filepath.Join(l.Root, "profiles", id, "home")
	for _, rel := range authFilesForTool(toolID) {
		cand := filepath.Join(profileHome, rel)
		if info, statErr := os.Stat(cand); statErr == nil && !info.IsDir() && info.Size() > 0 {
			return true
		}
	}
	return false
}

func (l *SandboxLayout) HasProfileAuth(profileID, toolID string) bool {
	if l.HasProfileAuthFile(profileID, toolID) {
		return true
	}
	if l == nil || l.Root == "" || !hasKeychainAuthForTool(toolID) {
		return false
	}
	id, err := validateProfileID(profileID)
	return err == nil && hasIsolatedKeychainAuth(l.ForTool(toolID).ProfileHome(id), toolID)
}

// ImportHostAuth copies known auth files for toolID from userHome into the isolated profile home once.
// It never writes to or mutates any file in userHome.
func (l *SandboxLayout) ImportHostAuth(userHome, profileID, toolID string) ([]string, error) {
	if strings.TrimSpace(userHome) == "" {
		return nil, errors.New("user home is required")
	}
	id, err := validateProfileID(profileID)
	if err != nil {
		return nil, err
	}
	profileHome := l.ProfileHome(id)
	return importToolLogin(userHome, profileHome, toolID)
}

func importToolLogin(userHome, profileHome, toolID string) ([]string, error) {
	relPaths := authFilesForTool(toolID)
	hasKeychain := hasKeychainAuthForTool(toolID)
	if len(relPaths) == 0 && !hasKeychain {
		return nil, fmt.Errorf("no auth import mapping for tool %q", toolID)
	}
	if err := os.MkdirAll(profileHome, 0700); err != nil {
		return nil, err
	}
	copied := make([]string, 0, len(relPaths)+1)
	for _, rel := range relPaths {
		src := filepath.Join(userHome, rel)
		dst := filepath.Join(profileHome, rel)
		if info, err := os.Stat(src); err != nil || info.IsDir() {
			continue
		}
		if err := copyFileStrict(src, dst); err != nil {
			return copied, err
		}
		copied = append(copied, rel)
	}
	if hasKeychain {
		kcCopied, kcErr := importHostKeychainAuth(userHome, profileHome, toolID)
		copied = append(copied, kcCopied...)
		if kcErr != nil && len(copied) == 0 {
			return copied, kcErr
		}
	}
	return copied, nil
}

func authFilesForTool(toolID string) []string {
	switch strings.ToLower(strings.TrimSpace(toolID)) {
	case "claude":
		return []string{".claude/.credentials.json", ".claude.json"}
	case "codex":
		return []string{".codex/auth.json"}
	case "gemini":
		return []string{".gemini/oauth_creds.json", ".gemini/settings.json"}
	case "qwen":
		return []string{".qwen/oauth_creds.json", ".qwen/settings.json"}
	default:
		return nil
	}
}

func copyFileStrict(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

func sanitizeSegment(raw, fallback string) string {
	s := strings.TrimSpace(raw)
	if s == "" || strings.ContainsAny(s, `/\..`) {
		return fallback
	}
	return s
}
