package tools

import (
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

// ListResult bundles discovered tools along with opt-in discovery flags.
type ListResult struct {
	Tools            []ToolEntry `json:"tools"`
	DiscoveryEnabled bool        `json:"discoveryEnabled"`
	MiseDetected     bool        `json:"miseDetected"`
}

// List inspects ONLY sandbox-managed tools and explicit manual overrides by default.
// Host PATH / mise shims and host CLI auth files are scanned ONLY when DiscoveryAccess is granted.
func (m *Manager) List() ListResult {
	snap := m.policy.Snapshot()
	allowHost := snap.Discovery.AllowPathScan
	allowAuth := snap.Discovery.AllowAuthCheck
	var sandboxBinDir, profileHome string
	if layout, err := m.policy.Layout(); err == nil && layout != nil {
		sandboxBinDir = layout.BinDir()
		profileHome = layout.ProfileHome(snap.ActiveProfileID)
	}

	var hostDirs []string
	miseFound := false
	if allowHost {
		hostDirs = m.collectHostSearchDirs()
		miseFound = findBinaryInDirs("mise", hostDirs) != ""
	}

	m.mu.RLock()
	overrides := make(map[string]string, len(m.overrides))
	maps.Copy(overrides, m.overrides)
	m.mu.RUnlock()

	entries := make([]ToolEntry, 0, len(m.specs))
	for _, sp := range m.specs {
		entries = append(entries, m.resolveEntry(sp, sandboxBinDir, profileHome, overrides[sp.ID], hostDirs, allowHost, allowAuth, miseFound))
	}
	return ListResult{
		Tools:            entries,
		DiscoveryEnabled: allowHost,
		MiseDetected:     miseFound,
	}
}

func (m *Manager) resolveEntry(
	sp ToolSpec,
	sandboxBinDir, profileHome, customPath string,
	hostDirs []string,
	allowHost, allowAuth, miseFound bool,
) ToolEntry {
	entry := ToolEntry{
		ID:             sp.ID,
		Name:           sp.Name,
		Source:         SourceNone,
		CustomPath:     customPath,
		LoginHint:      sp.LoginHint,
		InstallMethods: annotateMethods(sp.Methods, hostDirs, allowHost, miseFound),
	}

	if src, bin := m.resolveToolBinaryPath(sp, sandboxBinDir, customPath, hostDirs, allowHost); bin != "" {
		entry.Installed = true
		entry.Source = src
		entry.BinaryPath = bin
	}

	entry.Authenticated = m.checkAuthenticated(sp, profileHome, allowAuth)
	return entry
}

func (m *Manager) resolveToolBinaryPath(
	sp ToolSpec,
	sandboxBinDir, customPath string,
	hostDirs []string,
	allowHost bool,
) (ToolSource, string) {
	if customPath != "" && isExecutableFile(customPath) {
		return SourceCustomPath, customPath
	}
	if envBin := ExplicitEnvToolPath(sp.ID, m.userHome); envBin != "" {
		return SourceCustomPath, envBin
	}
	if sbBin := filepath.Join(sandboxBinDir, sp.BinName); isExecutableFile(sbBin) {
		return SourceSandbox, sbBin
	}
	if !allowHost {
		return SourceNone, ""
	}
	if hostBin := findBinaryInDirs(sp.BinName, hostDirs); hostBin != "" {
		return SourceHost, hostBin
	}
	return SourceNone, ""
}

func (m *Manager) checkAuthenticated(sp ToolSpec, profileHome string, allowHostAuth bool) bool {
	for _, rel := range sp.AuthFiles {
		if _, err := os.Stat(filepath.Join(profileHome, rel)); err == nil {
			return true
		}
		if allowHostAuth && m.userHome != "" {
			if _, err := os.Stat(filepath.Join(m.userHome, rel)); err == nil {
				return true
			}
		}
	}
	return false
}

func (m *Manager) collectHostSearchDirs() []string {
	seen := make(map[string]bool)
	out := make([]string, 0, 16)
	add := func(dir string) {
		clean := filepath.Clean(strings.TrimSpace(dir))
		if clean == "" || clean == "." || seen[clean] {
			return
		}
		seen[clean] = true
		out = append(out, clean)
	}
	if m.userHome != "" {
		add(filepath.Join(m.userHome, ".local", "share", "mise", "shims"))
		add(filepath.Join(m.userHome, ".local", "bin"))
		add(filepath.Join(m.userHome, ".claude", "local"))
		add(filepath.Join(m.userHome, ".bun", "bin"))
		add(filepath.Join(m.userHome, ".volta", "bin"))
		add(filepath.Join(m.userHome, ".cargo", "bin"))
		add(filepath.Join(m.userHome, ".npm-global", "bin"))
	}
	for _, d := range filepath.SplitList(os.Getenv("PATH")) {
		add(d)
	}
	for _, std := range []string{
		"/opt/homebrew/bin",
		"/usr/local/bin",
		"/usr/bin",
		"/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin",
		"/Applications/Codex.app/Contents/Resources",
		"/Applications/Codex.app/Contents/Resources/codex-cli/bin",
		"/Applications/Claude.app/Contents/Resources",
	} {
		add(std)
	}
	if m.userHome != "" {
		add(filepath.Join(m.userHome, "Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin"))
		add(filepath.Join(m.userHome, "Applications", "Codex.app", "Contents", "Resources"))
		add(filepath.Join(m.userHome, "Applications", "Codex.app", "Contents", "Resources", "codex-cli", "bin"))
	}
	return out
}

func annotateMethods(methods []InstallMethod, hostDirs []string, allowHost, miseFound bool) []InstallMethod {
	out := make([]InstallMethod, len(methods))
	for i, m := range methods {
		cp := m
		cp.Available = isMethodAvailable(m.Kind, hostDirs, allowHost, miseFound)
		out[i] = cp
	}
	return out
}

func isMethodAvailable(kind InstallMethodKind, hostDirs []string, allowHost, miseFound bool) bool {
	switch kind {
	case MethodOfficialBinary:
		_, err := exec.LookPath("curl")
		return err == nil
	case MethodMise:
		return miseFound
	case MethodHomebrew:
		return allowHost && findBinaryInDirs("brew", hostDirs) != ""
	case MethodNPM:
		return allowHost && findBinaryInDirs("npm", hostDirs) != ""
	case MethodCargo:
		return allowHost && findBinaryInDirs("cargo", hostDirs) != ""
	default:
		return false
	}
}

func findBinaryInDirs(bin string, dirs []string) string {
	for _, dir := range dirs {
		cand := filepath.Join(dir, bin)
		if isExecutableFile(cand) {
			return cand
		}
	}
	return ""
}

func ExplicitEnvToolPath(toolID, userHome string) string {
	id := strings.ToUpper(strings.TrimSpace(toolID))
	if id == "" {
		return ""
	}
	raw := strings.TrimSpace(os.Getenv("SOLIR_" + id + "_BIN"))
	if raw == "" {
		return ""
	}
	clean := filepath.Clean(raw)
	if err := sandbox.ValidateGrantPath(clean, userHome); err != nil {
		return ""
	}
	if !isExecutableFile(clean) {
		return ""
	}
	return clean
}

func isExecutableFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return false
	}
	return info.Mode()&0o111 != 0
}
