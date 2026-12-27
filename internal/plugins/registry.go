package plugins

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

type persistedPluginsFile struct {
	Version int                        `json:"version"`
	Plugins map[string]installedRecord `json:"plugins"`
}

type installedRecord struct {
	ViewerEpoch           string            `json:"viewerEpoch,omitempty"`
	Manifest              PluginManifest    `json:"manifest"`
	Enabled               bool              `json:"enabled"`
	SignatureVerified     bool              `json:"signatureVerified"`
	SignatureScheme       string            `json:"signatureScheme"`
	PermissionFingerprint string            `json:"permissionFingerprint"`
	SourceManifestSHA256  string            `json:"sourceManifestSha256"`
	InstalledAt           string            `json:"installedAt"`
	PendingUpdateVersion  string            `json:"pendingUpdateVersion,omitempty"`
	PendingCapabilities   []string          `json:"pendingCapabilities,omitempty"`
	UpdateGrowsAccess     bool              `json:"updateGrowsAccess,omitempty"`
	ConfigValues          map[string]string `json:"configValues,omitempty"`
}

type Registry struct {
	mu         sync.RWMutex
	solirHome  string
	path       string
	ledger     *auth.TrustLedger
	driver     sandbox.Driver
	layout     *sandbox.SandboxLayout
	userHome   string
	mlVerifier MLDSA87Verifier
	installed  map[string]installedRecord
}

func OpenRegistry(cfg RegistryConfig) (*Registry, error) {
	home, metaDir, err := statefile.EnsureMetaDir(cfg.SolirHome)
	if err != nil {
		return nil, err
	}
	ledger := cfg.TrustLedger
	if ledger == nil {
		opened, err := auth.OpenTrustLedger(home)
		if err != nil {
			return nil, fmt.Errorf("open trust ledger: %w", err)
		}
		ledger = opened
	}
	driver := cfg.SandboxDriver
	if driver == nil {
		driver = sandbox.NewDefaultDriver()
	}
	userHome := strings.TrimSpace(cfg.UserHome)
	if userHome == "" {
		if detected, err := os.UserHomeDir(); err == nil {
			userHome = detected
		}
	}
	reg := &Registry{
		solirHome:  home,
		path:       filepath.Join(metaDir, "plugins.json"),
		ledger:     ledger,
		driver:     driver,
		layout:     cfg.SandboxLayout,
		userHome:   userHome,
		mlVerifier: cfg.MLDSA87Verifier,
		installed:  make(map[string]installedRecord),
	}
	if err := reg.load(); err != nil {
		return nil, err
	}
	return reg, nil
}

func (r *Registry) List() []*clefpb.PluginEntry {
	if r == nil {
		return nil
	}
	r.mu.RLock()
	seen := make(map[string]struct{}, len(r.installed))
	out := make([]*clefpb.PluginEntry, 0, len(r.installed)+len(BuiltinCatalogBundles()))
	for id, rec := range r.installed {
		seen[id] = struct{}{}
		out = append(out, recordToPB(rec))
	}
	r.mu.RUnlock()

	for _, bundle := range BuiltinCatalogBundles() {
		manifest, manifestSHA, err := VerifyDualSignature(bundle, nil)
		if err != nil {
			continue
		}
		if _, exists := seen[manifest.ID]; exists {
			continue
		}
		seen[manifest.ID] = struct{}{}
		out = append(out, catalogEntryToPB(manifest, manifestSHA))
	}
	slices.SortFunc(out, func(a, b *clefpb.PluginEntry) int {
		return strings.Compare(a.GetId(), b.GetId())
	})
	return out
}

func (r *Registry) Install(req *clefpb.PluginInstallRequest) (*clefpb.PluginEntry, error) {
	if r == nil {
		return nil, errors.New("plugin registry is not initialized")
	}
	if req == nil {
		return nil, errors.New("plugin install request is required")
	}
	bundle, verifier, err := r.resolveBundle(req)
	if err != nil {
		return nil, err
	}
	manifest, manifestSHA, err := VerifyDualSignature(bundle, verifier)
	if err != nil {
		return nil, err
	}
	if reqID := strings.TrimSpace(req.GetPluginId()); reqID != "" && reqID != manifest.ID {
		return nil, fmt.Errorf("plugin id %q does not match manifest id %q", reqID, manifest.ID)
	}
	fp, err := VerifyConsentFingerprint(manifest.Capabilities, req.GetConsentFingerprint())
	if err != nil {
		return nil, err
	}

	r.mu.Lock()
	defer r.mu.Unlock()

	return r.commitInstallLocked(manifest, manifestSHA, fp)
}

func (r *Registry) commitInstallLocked(manifest PluginManifest, manifestSHA, fp string) (*clefpb.PluginEntry, error) {
	if _, exists := r.installed[manifest.ID]; exists {
		return nil, fmt.Errorf("plugin %q is already installed", manifest.ID)
	}
	if _, err := r.ledger.SetTrust(
		manifest.ID,
		auth.TrustKindPluginManifest,
		pluginTrustSubjectPath(manifest.ID),
		manifestSHA,
		true,
		manifest.Capabilities,
	); err != nil {
		return nil, fmt.Errorf("record plugin trust: %w", err)
	}
	if err := r.materializeBuiltinWorkerLocked(manifest); err != nil {
		return nil, err
	}
	rec := installedRecord{
		Manifest:              cloneManifest(manifest),
		Enabled:               true,
		SignatureVerified:     true,
		SignatureScheme:       SignatureSchemeHybrid,
		PermissionFingerprint: fp,
		SourceManifestSHA256:  manifestSHA,
		InstalledAt:           time.Now().UTC().Format(time.RFC3339),
		ViewerEpoch:           newViewerEpoch(manifest),
		ConfigValues:          defaultConfigValues(manifest.ConfigSchema),
	}
	r.installed[manifest.ID] = rec
	if err := r.saveLocked(); err != nil {
		delete(r.installed, manifest.ID)
		if rmErr := os.RemoveAll(r.pluginDir(manifest.ID)); rmErr != nil {
			return nil, fmt.Errorf("%w (cleanup failed: %w)", err, rmErr)
		}
		return nil, err
	}
	return recordToPB(rec), nil
}

func (r *Registry) Update(req *clefpb.PluginUpdateRequest) (*clefpb.PluginEntry, error) {
	if r == nil {
		return nil, errors.New("plugin registry is not initialized")
	}
	if req == nil {
		return nil, errors.New("plugin update request is required")
	}
	bundle, verifier, err := r.resolveBundle(req)
	if err != nil {
		return nil, err
	}
	nextManifest, nextSHA, err := VerifyDualSignature(bundle, verifier)
	if err != nil {
		return nil, err
	}
	if reqID := strings.TrimSpace(req.GetPluginId()); reqID != "" && reqID != nextManifest.ID {
		return nil, fmt.Errorf("plugin id %q does not match manifest id %q", reqID, nextManifest.ID)
	}

	r.mu.Lock()
	defer r.mu.Unlock()

	existing, ok := r.installed[nextManifest.ID]
	if !ok {
		return nil, fmt.Errorf("plugin %q is not installed", nextManifest.ID)
	}
	grows := auth.UpdateGrowsCapabilities(existing.Manifest.Capabilities, nextManifest.Capabilities)
	if grows && !req.GetReconsentApproved() {
		if err := r.recordPendingGrowthLocked(existing, nextManifest); err != nil {
			return nil, err
		}
		return nil, errors.New("plugin update grows capabilities: explicit re-consent required")
	}
	fp, err := resolveUpdateFingerprint(nextManifest.Capabilities, req.GetConsentFingerprint(), grows)
	if err != nil {
		return nil, err
	}
	return r.applyUpdateLocked(existing, nextManifest, nextSHA, fp)
}

func (r *Registry) Configure(pluginID string, values map[string]string) (*clefpb.PluginEntry, error) {
	return r.editInstalled(pluginID, func(record *installedRecord) error {
		nextConfig, err := mergeAndValidatePluginConfig(record.Manifest.ConfigSchema, record.ConfigValues, values)
		if err != nil {
			return err
		}
		record.ConfigValues = nextConfig
		return nil
	})
}

func (r *Registry) editInstalled(pluginID string, edit func(*installedRecord) error) (*clefpb.PluginEntry, error) {

	if r == nil {
		return nil, errors.New("plugin registry is not initialized")
	}
	cleanID := strings.TrimSpace(pluginID)
	if cleanID == "" {
		return nil, errors.New("plugin id is required")
	}
	r.mu.Lock()
	defer r.mu.Unlock()

	existing, ok := r.installed[cleanID]
	if !ok {
		return nil, fmt.Errorf("plugin %q is not installed", cleanID)
	}
	updated := cloneRecord(existing)
	if err := edit(&updated); err != nil {
		return nil, err
	}
	r.installed[cleanID] = updated
	if err := r.saveLocked(); err != nil {
		r.installed[cleanID] = existing
		return nil, err
	}
	return recordToPB(updated), nil
}

func (r *Registry) ConfigSnapshot(pluginID string) (map[string]string, bool, bool) {
	if r == nil {
		return nil, false, false
	}
	cleanID := strings.TrimSpace(pluginID)
	r.mu.RLock()
	defer r.mu.RUnlock()
	rec, ok := r.installed[cleanID]
	if !ok {
		return nil, false, false
	}
	out := defaultConfigValues(rec.Manifest.ConfigSchema)
	if len(rec.ConfigValues) > 0 {
		if out == nil {
			out = make(map[string]string, len(rec.ConfigValues))
		}
		maps.Copy(out, rec.ConfigValues)
	}
	return out, true, rec.Enabled
}

func (r *Registry) HasInstalledSecretSchema() bool {
	if r == nil {
		return false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	for _, rec := range r.installed {
		for _, field := range rec.Manifest.ConfigSchema {
			if field.Kind == "secret" {
				return true
			}
		}
	}
	return false
}

func (r *Registry) Toggle(pluginID string, enabled bool) (*clefpb.PluginEntry, error) {
	return r.editInstalled(pluginID, func(record *installedRecord) error {
		if !enabled && len(record.Manifest.Viewers) > 0 {
			record.ViewerEpoch = rand.Text()
		}
		record.Enabled = enabled
		return nil
	})
}

func (r *Registry) Remove(pluginID string) (bool, error) {
	if r == nil {
		return false, errors.New("plugin registry is not initialized")
	}
	cleanID := strings.TrimSpace(pluginID)
	if cleanID == "" {
		return false, errors.New("plugin id is required")
	}
	r.mu.Lock()
	defer r.mu.Unlock()

	existing, ok := r.installed[cleanID]
	if !ok {
		return false, nil
	}
	if _, err := r.ledger.SetTrust(
		cleanID,
		auth.TrustKindPluginManifest,
		pluginTrustSubjectPath(cleanID),
		existing.SourceManifestSHA256,
		false,
		existing.Manifest.Capabilities,
	); err != nil {
		return false, fmt.Errorf("revoke plugin trust: %w", err)
	}
	delete(r.installed, cleanID)
	if err := r.saveLocked(); err != nil {
		r.installed[cleanID] = existing
		return false, err
	}
	if err := os.RemoveAll(r.pluginDir(cleanID)); err != nil {
		return true, fmt.Errorf("remove plugin worker directory: %w", err)
	}
	return true, nil
}

func (r *Registry) ResolvePanelAction(pluginID, panelID, action string) (string, error) {
	if r == nil {
		return "", errors.New("plugin registry is not initialized")
	}
	cleanAction := strings.TrimSpace(action)
	if cleanAction == "" || containsControlChars(cleanAction) {
		return "", errors.New("plugin action is required")
	}
	cleanPanel := strings.TrimSpace(panelID)
	if containsControlChars(cleanPanel) {
		return "", errors.New("invalid plugin panel id")
	}
	rec, err := r.lookupRunnablePlugin(pluginID)
	if err != nil {
		return "", err
	}
	return matchDeclaredPanelAction(rec.Manifest, cleanPanel, cleanAction)
}

type bundleRequest interface {
	GetManifestJson() string
	GetEd25519SigHex() string
	GetMlDsa_87SigHex() string
	GetEd25519PubHex() string
	GetMlDsa_87PubHex() string
	GetPluginId() string
}

func (r *Registry) resolveBundle(req bundleRequest) (SignedBundle, MLDSA87Verifier, error) {
	if strings.TrimSpace(req.GetManifestJson()) != "" {
		return SignedBundle{
			ManifestJSON:  req.GetManifestJson(),
			Ed25519SigHex: req.GetEd25519SigHex(),
			MLDSA87SigHex: req.GetMlDsa_87SigHex(),
			Ed25519PubHex: req.GetEd25519PubHex(),
			MLDSA87PubHex: req.GetMlDsa_87PubHex(),
		}, r.mlVerifier, nil
	}
	cleanID := strings.TrimSpace(req.GetPluginId())
	if cleanID == "" {
		return SignedBundle{}, nil, errors.New("plugin_id or manifest_json is required")
	}
	bundle, ok := LookupCatalogBundle(cleanID)
	if !ok {
		return SignedBundle{}, nil, fmt.Errorf("plugin %q not found in built-in catalog", cleanID)
	}
	return bundle, nil, nil
}

func (r *Registry) recordPendingGrowthLocked(existing installedRecord, nextManifest PluginManifest) error {
	pending := cloneRecord(existing)
	pending.PendingUpdateVersion = nextManifest.Version
	pending.PendingCapabilities = slices.Clone(nextManifest.Capabilities)
	pending.UpdateGrowsAccess = true
	r.installed[nextManifest.ID] = pending
	if err := r.saveLocked(); err != nil {
		r.installed[nextManifest.ID] = existing
		return err
	}
	return nil
}

func (r *Registry) applyUpdateLocked(
	existing installedRecord,
	nextManifest PluginManifest,
	nextSHA string,
	fp string,
) (*clefpb.PluginEntry, error) {
	if _, err := r.ledger.SetTrust(
		nextManifest.ID,
		auth.TrustKindPluginManifest,
		pluginTrustSubjectPath(nextManifest.ID),
		nextSHA,
		true,
		nextManifest.Capabilities,
	); err != nil {
		return nil, fmt.Errorf("update plugin trust: %w", err)
	}
	if err := r.materializeBuiltinWorkerLocked(nextManifest); err != nil {
		return nil, err
	}
	updated := installedRecord{
		Manifest:              cloneManifest(nextManifest),
		Enabled:               existing.Enabled,
		SignatureVerified:     true,
		SignatureScheme:       SignatureSchemeHybrid,
		PermissionFingerprint: fp,
		SourceManifestSHA256:  nextSHA,
		InstalledAt:           existing.InstalledAt,
		ViewerEpoch:           newViewerEpoch(nextManifest),
		ConfigValues:          retainAllowedConfigValues(nextManifest.ConfigSchema, existing.ConfigValues),
	}
	r.installed[nextManifest.ID] = updated
	if err := r.saveLocked(); err != nil {
		r.installed[nextManifest.ID] = existing
		return nil, err
	}
	return recordToPB(updated), nil
}

func (r *Registry) load() error {
	raw, err := os.ReadFile(r.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("read plugins registry: %w", err)
	}
	var persisted persistedPluginsFile
	if err := json.Unmarshal(raw, &persisted); err != nil {
		return fmt.Errorf("decode plugins registry: %w", err)
	}
	for key, rec := range persisted.Plugins {
		normalized, err := normalizeManifest(rec.Manifest)
		if err != nil {
			return fmt.Errorf("invalid persisted plugin %q: %w", key, err)
		}
		rec.Manifest = normalized
		rec.PendingCapabilities = normalizeStringSet(rec.PendingCapabilities, true)
		if rec.SignatureScheme == "" {
			rec.SignatureScheme = SignatureSchemeHybrid
		}
		if rec.PermissionFingerprint == "" {
			rec.PermissionFingerprint = auth.CanonicalPermissionFingerprint(normalized.Capabilities)
		}
		r.installed[normalized.ID] = rec
	}
	return nil
}

func (r *Registry) saveLocked() error {
	payload := persistedPluginsFile{
		Version: 1,
		Plugins: r.installed,
	}
	return statefile.WriteJSON(r.path, payload)
}

func resolveUpdateFingerprint(capabilities []string, consentFingerprint string, grows bool) (string, error) {
	if grows || strings.TrimSpace(consentFingerprint) != "" {
		return VerifyConsentFingerprint(capabilities, consentFingerprint)
	}
	return auth.CanonicalPermissionFingerprint(capabilities), nil
}

func matchDeclaredPanelAction(manifest PluginManifest, panelID, action string) (string, error) {
	if len(manifest.Panels) == 0 {
		return "", fmt.Errorf("plugin %q does not declare any panels", manifest.ID)
	}
	if panelID != "" {
		for _, panel := range manifest.Panels {
			if panel.ID != panelID {
				continue
			}
			if !slices.Contains(panel.Actions, action) {
				return "", fmt.Errorf("plugin %q panel %q does not declare action %q", manifest.ID, panelID, action)
			}
			return panel.ID, nil
		}
		return "", fmt.Errorf("plugin %q does not declare panel %q", manifest.ID, panelID)
	}
	for _, panel := range manifest.Panels {
		if slices.Contains(panel.Actions, action) {
			return panel.ID, nil
		}
	}
	return "", fmt.Errorf("plugin %q does not declare action %q", manifest.ID, action)
}

func pluginTrustSubjectPath(pluginID string) string {
	return "plugin://" + strings.TrimSpace(pluginID)
}
