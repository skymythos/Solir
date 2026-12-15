package tools

import (
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type ListResult struct {
	Tools            []ToolEntry `json:"tools"`
	DiscoveryEnabled bool        `json:"discoveryEnabled"`
	MiseDetected     bool        `json:"miseDetected"`
}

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

	cachedUpdates := m.snapshotUpdateCache()

	entries := make([]ToolEntry, 0, len(m.specs))
	for _, sp := range m.specs {
		entry := m.resolveEntry(sp, sandboxBinDir, profileHome, overrides[sp.ID], hostDirs, allowHost, allowAuth, miseFound)
		applyUpdateMetadata(&entry, sp, cachedUpdates[sp.ID])
		entries = append(entries, entry)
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
		CapabilityTier: sp.CapabilityTier,
		InstallMethods: annotateMethods(sp.Methods, hostDirs, allowHost, miseFound),
	}

	candidates := m.collectToolCandidates(sp, sandboxBinDir, customPath, hostDirs, allowHost)
	entry.Candidates = candidates
	if len(candidates) > 0 {
		winner := candidates[0]
		entry.Source = winner.Source
		entry.Version = winner.Version
		entry.RuntimeOrigin = winner.OriginLabel
		entry.CapabilityTier = winner.CapabilityTier
		if winner.Runnable {
			entry.Installed = true
			entry.BinaryPath = winner.BinaryPath
		}
	}

	entry.Authenticated = m.checkAuthenticated(sp, profileHome, allowAuth)
	return entry
}

func (m *Manager) collectToolCandidates(
	sp ToolSpec,
	sandboxBinDir, customPath string,
	hostDirs []string,
	allowHost bool,
) []RuntimeCandidate {
	var raw []RuntimeCandidate
	if customPath != "" && isExecutableFile(customPath) {
		raw = append(raw, buildRunnableCandidate(sp, SourceCustomPath, "Custom Path", customPath))
	} else if envBin := ExplicitEnvToolPath(sp.ID, m.userHome); envBin != "" {
		raw = append(raw, buildRunnableCandidate(sp, SourceCustomPath, "Custom Path", envBin))
	}

	if sandboxBinDir != "" {
		sbBin := filepath.Join(sandboxBinDir, sp.BinName)
		if isExecutableFile(sbBin) {
			raw = append(raw, buildRunnableCandidate(sp, SourceSandbox, "Solir Sandbox", sbBin))
		}
	}

	if allowHost {
		raw = append(raw, m.collectStandaloneCandidates(sp, hostDirs)...)
		raw = append(raw, m.collectDesktopAppCandidates(sp)...)
		raw = append(raw, m.collectDesktopBridgeCandidates(sp)...)
	}

	deduped := deduplicateCandidates(raw)
	slices.SortFunc(deduped, compareRuntimeCandidates)
	return deduped
}

func buildRunnableCandidate(sp ToolSpec, src ToolSource, origin, binPath string) RuntimeCandidate {
	return RuntimeCandidate{
		Source:         src,
		OriginLabel:    origin,
		BinaryPath:     binPath,
		Version:        probeBinaryVersion(binPath, sp.VersionArgs),
		CapabilityTier: sp.CapabilityTier,
		Runnable:       true,
	}
}

func (m *Manager) collectStandaloneCandidates(sp ToolSpec, hostDirs []string) []RuntimeCandidate {
	var out []RuntimeCandidate
	for _, dir := range hostDirs {
		if isDesktopBundleDir(dir) {
			continue
		}
		cand := filepath.Join(dir, sp.BinName)
		if !isExecutableFile(cand) {
			continue
		}
		out = append(out, buildRunnableCandidate(sp, SourceHost, "Standalone CLI", cand))
	}
	if sp.ID == "claude" && m.userHome != "" {
		versionsDir := filepath.Join(m.userHome, ".local", "share", "claude", "versions")
		for _, bin := range findVersionedBinaries(versionsDir, "") {
			out = append(out, buildRunnableCandidate(sp, SourceHost, "Standalone CLI", bin))
		}
	}
	return out
}

type desktopCandidateSpec struct {
	origin string
	path   string
}

func (m *Manager) collectDesktopAppCandidates(sp ToolSpec) []RuntimeCandidate {
	var out []RuntimeCandidate
	for _, spec := range m.desktopAppSpecs(sp.ID) {
		if !isExecutableFile(spec.path) {
			continue
		}
		out = append(out, buildRunnableCandidate(sp, SourceDesktopApp, spec.origin, spec.path))
	}
	if sp.ID == "claude" && m.userHome != "" {
		ccRoot := filepath.Join(m.userHome, "Library", "Application Support", "Claude", "claude-code")
		for _, bin := range findVersionedBinaries(ccRoot, "claude") {
			out = append(out, buildRunnableCandidate(sp, SourceDesktopApp, "Claude Desktop", bin))
		}
	}
	return out
}

func (m *Manager) desktopAppSpecs(toolID string) []desktopCandidateSpec {
	roots := m.appBundleRoots()
	var out []desktopCandidateSpec
	for _, root := range roots {
		switch toolID {
		case "codex":
			out = append(out,
				desktopCandidateSpec{origin: "Codex Desktop", path: filepath.Join(root, "Codex.app", "Contents", "Resources", "codex")},
				desktopCandidateSpec{origin: "Codex Desktop", path: filepath.Join(root, "Codex.app", "Contents", "Resources", "codex-cli", "bin", "codex")},
				desktopCandidateSpec{origin: "ChatGPT Desktop", path: filepath.Join(root, "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin", "codex")},
			)
		case "claude":
			out = append(out,
				desktopCandidateSpec{origin: "Claude Desktop", path: filepath.Join(root, "Claude.app", "Contents", "Resources", "claude")},
			)
		case "agy":
			out = append(out,
				desktopCandidateSpec{origin: "Gemini Desktop", path: filepath.Join(root, "Gemini.app", "Contents", "Helpers", "agy")},
			)
		}
	}
	return out
}

func (m *Manager) collectDesktopBridgeCandidates(sp ToolSpec) []RuntimeCandidate {
	if sp.ID != "agy" {
		return nil
	}
	var appPath string
	for _, root := range m.appBundleRoots() {
		cand := filepath.Join(root, "Antigravity.app")
		if info, err := os.Stat(cand); err == nil && info.IsDir() {
			appPath = cand
			break
		}
	}
	agentAPIPath := ""
	if m.userHome != "" {
		cand := filepath.Join(m.userHome, ".gemini", "antigravity", "bin", "agentapi")
		if isExecutableFile(cand) {
			agentAPIPath = cand
		}
	}
	if appPath == "" && agentAPIPath == "" {
		return nil
	}
	ver := ""
	if appPath != "" {
		ver = readPlistBundleVersion(appPath)
	}
	bridgePath := agentAPIPath
	if bridgePath == "" {
		bridgePath = appPath
	}
	return []RuntimeCandidate{{
		Source:         SourceDesktopBridge,
		OriginLabel:    "Antigravity Desktop (agentapi)",
		BinaryPath:     bridgePath,
		Version:        ver,
		CapabilityTier: "desktop_bridge",
		Runnable:       false,
	}}
}

func (m *Manager) appBundleRoots() []string {
	var roots []string
	if strings.TrimSpace(m.systemAppsDir) != "" {
		roots = append(roots, m.systemAppsDir)
	}
	if strings.TrimSpace(m.userHome) != "" {
		roots = append(roots, filepath.Join(m.userHome, "Applications"))
	}
	return roots
}

func findVersionedBinaries(rootDir, childName string) []string {
	entries, err := os.ReadDir(rootDir)
	if err != nil {
		return nil
	}
	var out []string
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		cand := filepath.Join(rootDir, entry.Name())
		if childName != "" {
			cand = filepath.Join(cand, childName)
		}
		if isExecutableFile(cand) {
			out = append(out, cand)
		}
	}
	return out
}

func isDesktopBundleDir(dir string) bool {
	normalized := filepath.ToSlash(dir)
	if strings.Contains(normalized, ".app/Contents/") {
		return true
	}
	return strings.Contains(normalized, "/Application Support/Claude/claude-code")
}

func deduplicateCandidates(in []RuntimeCandidate) []RuntimeCandidate {
	seen := make(map[string]int, len(in))
	out := make([]RuntimeCandidate, 0, len(in))
	for _, cand := range in {
		key := canonicalCandidateKey(cand)
		if idx, exists := seen[key]; exists {
			out[idx] = mergeDuplicateCandidate(out[idx], cand)
			continue
		}
		seen[key] = len(out)
		out = append(out, cand)
	}
	return out
}

func mergeDuplicateCandidate(existing, incoming RuntimeCandidate) RuntimeCandidate {
	winner := existing
	loser := incoming
	if compareRuntimeCandidates(incoming, existing) < 0 {
		winner = incoming
		loser = existing
	}
	if winner.Source == SourceCustomPath && loser.OriginLabel != "" && loser.OriginLabel != "Custom Path" {
		winner.OriginLabel = loser.OriginLabel
	}
	return winner
}

func canonicalCandidateKey(cand RuntimeCandidate) string {
	if !cand.Runnable {
		return "bridge:" + cand.OriginLabel + ":" + filepath.Clean(cand.BinaryPath)
	}
	clean := filepath.Clean(cand.BinaryPath)
	if resolved, err := filepath.EvalSymlinks(clean); err == nil && resolved != "" {
		return "bin:" + resolved
	}
	return "bin:" + clean
}

func sourcePriorityRank(src ToolSource) int {
	switch src {
	case SourceCustomPath:
		return 1
	case SourceSandbox:
		return 2
	case SourceHost:
		return 3
	case SourceDesktopApp:
		return 4
	case SourceDesktopBridge:
		return 5
	default:
		return 99
	}
}

func compareRuntimeCandidates(a, b RuntimeCandidate) int {
	rankA := sourcePriorityRank(a.Source)
	rankB := sourcePriorityRank(b.Source)
	if rankA != rankB {
		if rankA < rankB {
			return -1
		}
		return 1
	}
	if verCmp := compareSemver(b.Version, a.Version); verCmp != 0 {
		return verCmp
	}
	return strings.Compare(a.BinaryPath, b.BinaryPath)
}

func (m *Manager) checkAuthenticated(sp ToolSpec, profileHome string, allowHostAuth bool) bool {
	for _, rel := range sp.AuthFiles {
		if profileHome != "" {
			if _, err := os.Stat(filepath.Join(profileHome, rel)); err == nil {
				return true
			}
		}
		if allowHostAuth && m.userHome != "" {
			if _, err := os.Stat(filepath.Join(m.userHome, rel)); err == nil {
				return true
			}
		}
	}
	return m.checkKeychainAuthenticated(sp.ID, profileHome, allowHostAuth)
}

func (m *Manager) checkKeychainAuthenticated(toolID, profileHome string, allowHostAuth bool) bool {
	service, account := keychainSpecForTool(toolID)
	if service == "" {
		return false
	}
	if profileHome != "" && hasHostKeychainItem(profileHome, service, account) {
		return true
	}
	if allowHostAuth && m.userHome != "" {
		return hasHostKeychainItem(m.userHome, service, account)
	}
	return false
}

func keychainSpecForTool(toolID string) (string, string) {
	switch toolID {
	case "agy":
		return "gemini", "antigravity"
	case "claude":
		return "Claude Code-credentials", ""
	default:
		return "", ""
	}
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
	} {
		add(std)
	}
	for _, root := range m.appBundleRoots() {
		add(filepath.Join(root, "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin"))
		add(filepath.Join(root, "Codex.app", "Contents", "Resources"))
		add(filepath.Join(root, "Codex.app", "Contents", "Resources", "codex-cli", "bin"))
		add(filepath.Join(root, "Claude.app", "Contents", "Resources"))
		add(filepath.Join(root, "Gemini.app", "Contents", "Helpers"))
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
