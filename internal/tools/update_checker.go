package tools

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	UpgradeMethodSandbox        = "sandbox"
	UpgradeMethodSandboxInstall = "sandbox_install"
	UpgradeMethodHomebrew       = "homebrew"
	UpgradeMethodDesktopApp     = "desktop_app"
	UpgradeMethodNPM            = "npm"
	UpgradeMethodSelfUpdate     = "self_update"

	defaultNPMRegistryBaseURL = "https://registry.npmjs.org"
	defaultGitHubAPIBaseURL   = "https://api.github.com"
	defaultUpdateCacheTTL     = 15 * time.Minute
	defaultUpdateHTTPTimeout  = 10 * time.Second
	maxUpdateResponseBytes    = 1 << 20
)

type cachedToolUpdate struct {
	LatestVersion   string
	ReleaseNotesURL string
	CheckedAtUnix   int64
	CheckedAt       time.Time
}

type npmLatestResponse struct {
	Version  string `json:"version"`
	Homepage string `json:"homepage"`
}

type githubLatestReleaseResponse struct {
	TagName string `json:"tag_name"`
	HTMLURL string `json:"html_url"`
}

func newToolUpdateTransport() *http.Transport {
	return &http.Transport{
		Proxy:             http.ProxyFromEnvironment,
		DisableKeepAlives: true,
	}
}

func defaultToolUpdateHTTPClient() *http.Client {
	return &http.Client{
		Transport: newToolUpdateTransport(),
		Timeout:   defaultUpdateHTTPTimeout,
	}
}

func DetectUpgradeChannel(entry ToolEntry) (method string, cmd []string, runnable bool) {
	if entry.Source == SourceDesktopBridge {
		return UpgradeMethodSandboxInstall, nil, true
	}
	if entry.Source == SourceSandbox {
		return UpgradeMethodSandbox, nil, true
	}
	realPath := resolveRealBinaryPath(entry.BinaryPath)
	if isDesktopManagedEntry(entry, realPath) {
		return UpgradeMethodDesktopApp, nil, false
	}
	if !entry.Installed || entry.Source == SourceNone {
		return "", nil, false
	}
	return detectHostUpgradeChannel(entry, realPath)
}

func isDesktopManagedEntry(entry ToolEntry, realPath string) bool {
	if entry.Source == SourceDesktopApp {
		return true
	}
	return isDesktopBundlePath(entry.BinaryPath) || isDesktopBundlePath(realPath)
}

func detectHostUpgradeChannel(entry ToolEntry, realPath string) (string, []string, bool) {
	if brewCmd, ok := detectHomebrewUpgrade(realPath, entry.BinaryPath); ok {
		return UpgradeMethodHomebrew, brewCmd, true
	}
	id := strings.ToLower(strings.TrimSpace(entry.ID))
	npmPkg := npmPackageForTool(id)
	if npmPkg != "" && isNPMBinaryPath(entry.BinaryPath, realPath) {
		return UpgradeMethodNPM, []string{"npm", "install", "-g", npmPkg + "@latest"}, true
	}
	if isSelfUpdatingTool(id) {
		return UpgradeMethodSelfUpdate, []string{selfUpdateBinary(entry, id), "update"}, true
	}
	if npmPkg != "" {
		return UpgradeMethodNPM, []string{"npm", "install", "-g", npmPkg + "@latest"}, true
	}
	if id == "agy" {
		return UpgradeMethodSandboxInstall, nil, true
	}
	return "", nil, false
}

func resolveRealBinaryPath(binPath string) string {
	trimmed := strings.TrimSpace(binPath)
	if trimmed == "" {
		return ""
	}
	clean := filepath.Clean(trimmed)
	if resolved, err := filepath.EvalSymlinks(clean); err == nil && resolved != "" {
		return resolved
	}
	return clean
}

func isDesktopBundlePath(path string) bool {
	if strings.TrimSpace(path) == "" {
		return false
	}
	normalized := filepath.ToSlash(path)
	if strings.Contains(normalized, ".app/Contents/") {
		return true
	}
	return strings.Contains(normalized, "/Application Support/Claude/claude-code")
}

func detectHomebrewUpgrade(paths ...string) ([]string, bool) {
	for _, p := range paths {
		normalized := filepath.ToSlash(strings.TrimSpace(p))
		if normalized == "" {
			continue
		}
		if keg, ok := extractSegmentAfterMarker(normalized, "/Cellar/"); ok {
			return []string{"brew", "upgrade", keg}, true
		}
		if cask, ok := extractSegmentAfterMarker(normalized, "/Caskroom/"); ok {
			return []string{"brew", "upgrade", "--cask", cask}, true
		}
	}
	return nil, false
}

func extractSegmentAfterMarker(path, marker string) (string, bool) {
	idx := strings.Index(path, marker)
	if idx < 0 {
		return "", false
	}
	rest := path[idx+len(marker):]
	seg, _, _ := strings.Cut(rest, "/")
	if !isSafePackageToken(seg) {
		return "", false
	}
	return seg, true
}

func isSafePackageToken(token string) bool {
	if token == "" || strings.HasPrefix(token, "-") || strings.ContainsAny(token, " \t\r\n") {
		return false
	}
	return true
}

func isNPMBinaryPath(paths ...string) bool {
	markers := []string{
		"/node_modules/",
		"/.npm-global/",
		"/.nvm/",
		"/.volta/",
		"/.fnm/",
		"/.nodenv/",
		"/pnpm/",
		"/yarn/",
	}
	for _, p := range paths {
		normalized := filepath.ToSlash(strings.TrimSpace(p))
		if normalized == "" {
			continue
		}
		for _, m := range markers {
			if strings.Contains(normalized, m) {
				return true
			}
		}
	}
	return false
}

func isSelfUpdatingTool(id string) bool {
	return id == "claude" || id == "codex"
}

func selfUpdateBinary(entry ToolEntry, fallbackID string) string {
	if clean := strings.TrimSpace(entry.BinaryPath); clean != "" {
		return clean
	}
	return fallbackID
}

func npmPackageForTool(id string) string {
	src, ok := defaultToolUpdateSources[id]
	if !ok || src.Kind != UpdateSourceKindNPM {
		return ""
	}
	return strings.TrimSpace(src.PackageOrRepo)
}

func isUpdateAvailable(latest, current string) bool {
	latest = strings.TrimSpace(latest)
	current = strings.TrimSpace(current)
	if latest == "" || current == "" {
		return false
	}
	return compareSemver(latest, current) > 0
}

func applyUpdateMetadata(entry *ToolEntry, sp ToolSpec, cached cachedToolUpdate) {
	method, _, _ := DetectUpgradeChannel(*entry)
	entry.UpgradeMethod = method
	entry.ReleaseNotesURL = sp.UpdateSource.ReleaseNotesURL
	if cached.CheckedAtUnix == 0 && cached.LatestVersion == "" && cached.ReleaseNotesURL == "" {
		return
	}
	entry.LatestVersion = cached.LatestVersion
	entry.CheckedAtUnix = cached.CheckedAtUnix
	if cached.ReleaseNotesURL != "" {
		entry.ReleaseNotesURL = cached.ReleaseNotesURL
	}
	entry.UpdateAvailable = isUpdateAvailable(cached.LatestVersion, entry.Version)
}

type updateCheckOutcome struct {
	toolID    string
	attempted bool
	cached    cachedToolUpdate
	err       error
}

func (m *Manager) CheckUpdates(ctx context.Context, toolIDs []string, forceRefresh bool) ([]ToolEntry, error) {
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	targets, err := m.resolveRequestedSpecs(toolIDs)
	if err != nil {
		return nil, err
	}
	now := m.nowTime()
	ttl := m.updateCacheTTL()
	existing := m.snapshotUpdateCache()
	client := m.updateHTTPClient()

	outcomes := m.runUpdateFetches(ctx, client, targets, existing, now, ttl, forceRefresh)
	attempted, succeeded, firstErr := m.commitUpdateOutcomes(outcomes)
	entries := m.List().Tools
	if ctx.Err() != nil {
		return entries, ctx.Err()
	}
	if attempted > 0 && succeeded == 0 && firstErr != nil {
		return entries, firstErr
	}
	return entries, nil
}

func (m *Manager) runUpdateFetches(
	ctx context.Context,
	client *http.Client,
	targets []ToolSpec,
	existing map[string]cachedToolUpdate,
	now time.Time,
	ttl time.Duration,
	forceRefresh bool,
) []updateCheckOutcome {
	outcomes := make([]updateCheckOutcome, len(targets))
	var wg sync.WaitGroup
	for i, sp := range targets {
		cached, hasCache := existing[sp.ID]
		if !forceRefresh && hasCache && isUpdateCacheFresh(cached, now, ttl) {
			continue
		}
		if sp.UpdateSource.Kind == UpdateSourceKindURL || sp.UpdateSource.Kind == "" {
			outcomes[i] = updateCheckOutcome{
				toolID: sp.ID,
				cached: cachedToolUpdate{
					ReleaseNotesURL: sp.UpdateSource.ReleaseNotesURL,
					CheckedAtUnix:   now.Unix(),
					CheckedAt:       now,
				},
			}
			continue
		}
		wg.Go(func() {
			latest, releaseURL, fetchErr := m.fetchToolUpdate(ctx, client, sp)
			outcomes[i] = updateCheckOutcome{
				toolID:    sp.ID,
				attempted: true,
				err:       fetchErr,
				cached: cachedToolUpdate{
					LatestVersion:   latest,
					ReleaseNotesURL: releaseURL,
					CheckedAtUnix:   now.Unix(),
					CheckedAt:       now,
				},
			}
		})
	}
	wg.Wait()
	return outcomes
}

func (m *Manager) commitUpdateOutcomes(outcomes []updateCheckOutcome) (int, int, error) {
	var firstErr error
	attempted := 0
	succeeded := 0
	m.updateMu.Lock()
	defer m.updateMu.Unlock()
	if m.updateCache == nil {
		m.updateCache = make(map[string]cachedToolUpdate)
	}
	for _, out := range outcomes {
		if out.toolID == "" {
			continue
		}
		if out.attempted {
			attempted++
		}
		if out.err != nil {
			if firstErr == nil {
				firstErr = out.err
			}
			slog.Debug("tool update check failed", "tool", out.toolID, "err", out.err)
			continue
		}
		if out.attempted {
			succeeded++
		}
		m.updateCache[out.toolID] = out.cached
	}
	return attempted, succeeded, firstErr
}

func (m *Manager) resolveRequestedSpecs(toolIDs []string) ([]ToolSpec, error) {
	if len(toolIDs) == 0 {
		return append([]ToolSpec(nil), m.specs...), nil
	}
	seen := make(map[string]bool, len(toolIDs))
	targets := make([]ToolSpec, 0, len(toolIDs))
	for _, raw := range toolIDs {
		id := strings.ToLower(strings.TrimSpace(raw))
		if id == "" || seen[id] {
			continue
		}
		sp, ok := m.LookupSpec(id)
		if !ok {
			return nil, fmt.Errorf("unknown tool preset: %s", id)
		}
		seen[id] = true
		targets = append(targets, sp)
	}
	if len(targets) == 0 {
		return append([]ToolSpec(nil), m.specs...), nil
	}
	return targets, nil
}

func (m *Manager) fetchToolUpdate(ctx context.Context, client *http.Client, sp ToolSpec) (string, string, error) {
	switch sp.UpdateSource.Kind {
	case UpdateSourceKindNPM:
		return m.fetchNPMUpdate(ctx, client, sp)
	case UpdateSourceKindGitHubRelease:
		return m.fetchGitHubReleaseUpdate(ctx, client, sp)
	default:
		return "", sp.UpdateSource.ReleaseNotesURL, nil
	}
}

func (m *Manager) fetchNPMUpdate(ctx context.Context, client *http.Client, sp ToolSpec) (string, string, error) {
	pkg := strings.TrimLeft(strings.TrimSpace(sp.UpdateSource.PackageOrRepo), "/")
	if pkg == "" {
		return "", sp.UpdateSource.ReleaseNotesURL, fmt.Errorf("tool %s missing npm package", sp.ID)
	}
	endpoint := strings.TrimRight(m.registryBaseURL(), "/") + "/" + pkg + "/latest"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return "", sp.UpdateSource.ReleaseNotesURL, err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return "", sp.UpdateSource.ReleaseNotesURL, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return "", sp.UpdateSource.ReleaseNotesURL, fmt.Errorf("npm registry returned status %d for %s", resp.StatusCode, pkg)
	}
	var payload npmLatestResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxUpdateResponseBytes)).Decode(&payload); err != nil {
		return "", sp.UpdateSource.ReleaseNotesURL, fmt.Errorf("decode npm response for %s: %w", pkg, err)
	}
	latest := strings.TrimPrefix(strings.TrimSpace(payload.Version), "v")
	if latest == "" {
		return "", sp.UpdateSource.ReleaseNotesURL, errors.New("npm registry response missing version")
	}
	releaseURL := sp.UpdateSource.ReleaseNotesURL
	if releaseURL == "" {
		releaseURL = strings.TrimSpace(payload.Homepage)
	}
	return latest, releaseURL, nil
}

func (m *Manager) fetchGitHubReleaseUpdate(ctx context.Context, client *http.Client, sp ToolSpec) (string, string, error) {
	repo := strings.Trim(strings.TrimSpace(sp.UpdateSource.PackageOrRepo), "/")
	if repo == "" {
		return "", sp.UpdateSource.ReleaseNotesURL, fmt.Errorf("tool %s missing github repo", sp.ID)
	}
	endpoint := strings.TrimRight(m.githubAPIBaseURL(), "/") + "/repos/" + repo + "/releases/latest"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return "", sp.UpdateSource.ReleaseNotesURL, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "solir-tool-updater")
	resp, err := client.Do(req)
	if err != nil {
		return "", sp.UpdateSource.ReleaseNotesURL, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return "", sp.UpdateSource.ReleaseNotesURL, fmt.Errorf("github api returned status %d for %s", resp.StatusCode, repo)
	}
	var payload githubLatestReleaseResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxUpdateResponseBytes)).Decode(&payload); err != nil {
		return "", sp.UpdateSource.ReleaseNotesURL, fmt.Errorf("decode github release for %s: %w", repo, err)
	}
	latest := strings.TrimPrefix(strings.TrimSpace(payload.TagName), "v")
	if latest == "" {
		return "", sp.UpdateSource.ReleaseNotesURL, errors.New("github release response missing tag_name")
	}
	releaseURL := strings.TrimSpace(payload.HTMLURL)
	if releaseURL == "" {
		releaseURL = sp.UpdateSource.ReleaseNotesURL
	}
	return latest, releaseURL, nil
}

func isUpdateCacheFresh(cached cachedToolUpdate, now time.Time, ttl time.Duration) bool {
	if cached.CheckedAt.IsZero() {
		return false
	}
	age := now.Sub(cached.CheckedAt)
	return age >= 0 && age < ttl
}

func (m *Manager) snapshotUpdateCache() map[string]cachedToolUpdate {
	m.updateMu.RLock()
	defer m.updateMu.RUnlock()
	if len(m.updateCache) == 0 {
		return nil
	}
	cp := make(map[string]cachedToolUpdate, len(m.updateCache))
	maps.Copy(cp, m.updateCache)
	return cp
}

func (m *Manager) updateHTTPClient() *http.Client {
	if m.HTTPClient != nil {
		return m.HTTPClient
	}
	return defaultToolUpdateHTTPClient()
}

func (m *Manager) registryBaseURL() string {
	if trimmed := strings.TrimSpace(m.RegistryBaseURL); trimmed != "" {
		return trimmed
	}
	return defaultNPMRegistryBaseURL
}

func (m *Manager) githubAPIBaseURL() string {
	if trimmed := strings.TrimSpace(m.GitHubAPIBaseURL); trimmed != "" {
		return trimmed
	}
	return defaultGitHubAPIBaseURL
}

func (m *Manager) updateCacheTTL() time.Duration {
	if m.UpdateCacheTTL > 0 {
		return m.UpdateCacheTTL
	}
	return defaultUpdateCacheTTL
}

func (m *Manager) nowTime() time.Time {
	if m.nowFunc != nil {
		return m.nowFunc()
	}
	return time.Now().UTC()
}
