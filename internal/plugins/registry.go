package plugins

import (
	"bytes"
	"context"
	"crypto/subtle"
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
)

type workerEnvContextKey struct{}

func WithWorkerEnv(ctx context.Context, env map[string]string) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	if len(env) == 0 {
		return ctx
	}
	cloned := make(map[string]string, len(env))
	for k, v := range env {
		cleanKey := strings.TrimSpace(k)
		if !isAllowedPluginEnvKey(cleanKey) || containsControlChars(v) {
			continue
		}
		cloned[cleanKey] = v
	}
	if len(cloned) == 0 {
		return ctx
	}
	return context.WithValue(ctx, workerEnvContextKey{}, cloned)
}

func isAllowedPluginEnvKey(key string) bool {
	if !strings.HasPrefix(key, "SOLIR_PLUGIN_") {
		return false
	}
	return key != "SOLIR_PLUGIN_ID" && key != "SOLIR_PLUGIN_VERSION"
}

type persistedPluginsFile struct {
	Version int                        `json:"version"`
	Plugins map[string]installedRecord `json:"plugins"`
}

type installedRecord struct {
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
	home := strings.TrimSpace(cfg.SolirHome)
	if home == "" {
		return nil, errors.New("solir home directory is required")
	}
	metaDir := filepath.Join(home, "meta")
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		return nil, fmt.Errorf("create plugins meta dir: %w", err)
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
	bundle, verifier, err := r.resolveInstallBundle(req)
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
	bundle, verifier, err := r.resolveUpdateBundle(req)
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
	nextConfig, err := mergeAndValidatePluginConfig(existing.Manifest.ConfigSchema, existing.ConfigValues, values)
	if err != nil {
		return nil, err
	}
	updated := cloneRecord(existing)
	updated.ConfigValues = nextConfig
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
	updated.Enabled = enabled
	r.installed[cleanID] = updated
	if err := r.saveLocked(); err != nil {
		r.installed[cleanID] = existing
		return nil, err
	}
	return recordToPB(updated), nil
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

func (r *Registry) RunWorker(
	ctx context.Context,
	pluginID string,
	workDir string,
	args []string,
) (string, string, error) {
	if r == nil {
		return "", "", errors.New("plugin registry is not initialized")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	rec, err := r.lookupRunnablePlugin(pluginID)
	if err != nil {
		return "", "", err
	}
	if err := r.ledger.RequireTrusted(
		rec.Manifest.ID,
		auth.TrustKindPluginManifest,
		pluginTrustSubjectPath(rec.Manifest.ID),
		rec.SourceManifestSHA256,
		rec.Manifest.Capabilities,
	); err != nil {
		return "", "", err
	}
	layout, err := r.resolveSandboxLayout()
	if err != nil {
		return "", "", err
	}
	cleanWorkDir, err := validateWorkerWorkDir(workDir, r.userHome)
	if err != nil {
		return "", "", err
	}
	workerBin, err := resolveWorkerEntrypoint(rec.Manifest.WorkerEntrypoint, r.pluginDir(rec.Manifest.ID), cleanWorkDir, layout, r.userHome)
	if err != nil {
		return "", "", err
	}
	if err := verifyWorkerSHA256(workerBin, rec.Manifest.WorkerSHA256); err != nil {
		return "", "", err
	}
	return r.execSandboxedWorker(ctx, rec, layout, cleanWorkDir, workerBin, args)
}

func (r *Registry) resolveInstallBundle(req *clefpb.PluginInstallRequest) (SignedBundle, MLDSA87Verifier, error) {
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

func (r *Registry) resolveUpdateBundle(req *clefpb.PluginUpdateRequest) (SignedBundle, MLDSA87Verifier, error) {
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
		ConfigValues:          retainAllowedConfigValues(nextManifest.ConfigSchema, existing.ConfigValues),
	}
	r.installed[nextManifest.ID] = updated
	if err := r.saveLocked(); err != nil {
		r.installed[nextManifest.ID] = existing
		return nil, err
	}
	return recordToPB(updated), nil
}

func (r *Registry) lookupRunnablePlugin(pluginID string) (installedRecord, error) {
	cleanID := strings.TrimSpace(pluginID)
	if cleanID == "" {
		return installedRecord{}, errors.New("plugin id is required")
	}
	r.mu.RLock()
	rec, ok := r.installed[cleanID]
	r.mu.RUnlock()
	if !ok {
		return installedRecord{}, fmt.Errorf("plugin %q is not installed", cleanID)
	}
	if !rec.Enabled {
		return installedRecord{}, fmt.Errorf("plugin %q is disabled", cleanID)
	}
	if !rec.SignatureVerified {
		return installedRecord{}, fmt.Errorf("plugin %q signature is not verified", cleanID)
	}
	if strings.TrimSpace(rec.Manifest.WorkerEntrypoint) == "" {
		return installedRecord{}, fmt.Errorf("plugin %q does not declare a worker entrypoint", cleanID)
	}
	return cloneRecord(rec), nil
}

func (r *Registry) resolveSandboxLayout() (*sandbox.SandboxLayout, error) {
	if r.layout != nil {
		return r.layout, nil
	}
	return sandbox.NewLayout(filepath.Join(r.solirHome, "sandbox"))
}

func (r *Registry) execSandboxedWorker(
	ctx context.Context,
	rec installedRecord,
	layout *sandbox.SandboxLayout,
	workDir string,
	workerBin string,
	args []string,
) (string, string, error) {
	env := map[string]string{
		"SOLIR_PLUGIN_ID":      rec.Manifest.ID,
		"SOLIR_PLUGIN_VERSION": rec.Manifest.Version,
	}
	if extra, ok := ctx.Value(workerEnvContextKey{}).(map[string]string); ok {
		for k, v := range extra {
			if isAllowedPluginEnvKey(k) && !containsControlChars(v) {
				env[k] = v
			}
		}
	}
	prepared, err := r.driver.Prepare(ctx, sandbox.ExecSpec{
		SessionID:       pluginSessionID(rec.Manifest.ID),
		ProfileID:       "default",
		WorkDir:         workDir,
		ReadOnlyWorkDir: !capabilitiesAllowWrite(rec.Manifest.Capabilities),
		Binary:          workerBin,
		Args:            slices.Clone(args),
		Env:             env,
		Layout:          layout,
		UserHome:        r.userHome,
		Grants:          workerBinaryGrants(workerBin, workDir, layout.Root),
		AllowDirect:     false,
	})
	if err != nil {
		return "", "", fmt.Errorf("prepare plugin worker sandbox: %w", err)
	}
	if prepared.Cleanup != nil {
		defer prepared.Cleanup()
	}
	var stdoutBuf, stderrBuf bytes.Buffer
	prepared.Cmd.Stdout = &stdoutBuf
	prepared.Cmd.Stderr = &stderrBuf
	runErr := prepared.Cmd.Run()
	return stdoutBuf.String(), stderrBuf.String(), runErr
}

func (r *Registry) pluginDir(pluginID string) string {
	return filepath.Join(r.solirHome, "plugins", pluginDirSegment(pluginID))
}

func (r *Registry) materializeBuiltinWorkerLocked(manifest PluginManifest) error {
	if manifest.PublisherID != builtinPublisherID {
		return nil
	}
	script, ok := LookupCatalogWorkerScript(manifest.ID)
	if !ok {
		return nil
	}
	entry := strings.TrimSpace(manifest.WorkerEntrypoint)
	if entry == "" || filepath.IsAbs(entry) {
		return fmt.Errorf("builtin plugin %q requires relative worker entrypoint", manifest.ID)
	}
	scriptBytes := []byte(script)
	scriptSHA := auth.ComputeContentSHA256(scriptBytes)
	if manifest.WorkerSHA256 != "" && subtle.ConstantTimeCompare([]byte(scriptSHA), []byte(manifest.WorkerSHA256)) != 1 {
		return fmt.Errorf("builtin plugin %q worker script sha256 mismatch", manifest.ID)
	}
	targetPath, err := sandbox.ValidateJailedPath(r.pluginDir(manifest.ID), entry)
	if err != nil {
		return fmt.Errorf("builtin plugin %q worker path rejected: %w", manifest.ID, err)
	}
	if err := writeFileAtomicWithMode(targetPath, scriptBytes, 0o700); err != nil {
		return fmt.Errorf("materialize builtin plugin worker: %w", err)
	}
	return verifyWorkerSHA256(targetPath, scriptSHA)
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
	raw, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return fmt.Errorf("encode plugins registry: %w", err)
	}
	return writeFileAtomic0600(r.path, raw)
}

func resolveUpdateFingerprint(capabilities []string, consentFingerprint string, grows bool) (string, error) {
	if grows || strings.TrimSpace(consentFingerprint) != "" {
		return VerifyConsentFingerprint(capabilities, consentFingerprint)
	}
	return auth.CanonicalPermissionFingerprint(capabilities), nil
}

func validateWorkerWorkDir(workDir, userHome string) (string, error) {
	clean := strings.TrimSpace(workDir)
	if clean == "" {
		return "", nil
	}
	if !filepath.IsAbs(clean) {
		return "", errors.New("worker workdir must be an absolute path")
	}
	if err := sandbox.ValidateGrantPath(clean, userHome); err != nil {
		return "", fmt.Errorf("invalid worker workdir: %w", err)
	}
	return filepath.Clean(clean), nil
}

func resolveWorkerEntrypoint(entry, pluginDir, workDir string, layout *sandbox.SandboxLayout, userHome string) (string, error) {
	clean := strings.TrimSpace(entry)
	if clean == "" || containsControlChars(clean) {
		return "", errors.New("invalid plugin worker entrypoint")
	}
	if filepath.IsAbs(clean) {
		return validateExecutableFile(filepath.Clean(clean), userHome)
	}
	if resolved, ok := resolveMaterializedWorker(pluginDir, clean, userHome); ok {
		return resolved, nil
	}
	if strings.ContainsAny(clean, `/\`) {
		if workDir == "" {
			return "", errors.New("relative worker entrypoint requires workdir")
		}
		jailed, err := sandbox.ValidateJailedPath(workDir, clean)
		if err != nil {
			return "", fmt.Errorf("worker entrypoint escapes workdir: %w", err)
		}
		return validateExecutableFile(jailed, userHome)
	}
	return findExecutableOnPath(clean, layout, userHome)
}

func resolveMaterializedWorker(pluginDir, entry, userHome string) (string, bool) {
	if strings.TrimSpace(pluginDir) == "" {
		return "", false
	}
	jailed, err := sandbox.ValidateJailedPath(pluginDir, entry)
	if err != nil {
		return "", false
	}
	resolved, err := validateExecutableFile(jailed, userHome)
	if err != nil {
		return "", false
	}
	return resolved, true
}

func verifyWorkerSHA256(path, expectedSHA string) error {
	cleanExpected := strings.ToLower(strings.TrimSpace(expectedSHA))
	if cleanExpected == "" {
		return nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read worker entrypoint for sha256 verification: %w", err)
	}
	actual := auth.ComputeContentSHA256(data)
	if subtle.ConstantTimeCompare([]byte(actual), []byte(cleanExpected)) != 1 {
		return fmt.Errorf("worker entrypoint sha256 mismatch: expected %s, got %s", cleanExpected, actual)
	}
	return nil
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

func pluginDirSegment(pluginID string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(pluginID)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('_')
	}
	seg := strings.Trim(b.String(), ".")
	if seg == "" || strings.Contains(seg, "..") {
		return "plugin"
	}
	return seg
}

func findExecutableOnPath(name string, layout *sandbox.SandboxLayout, userHome string) (string, error) {
	candidates := make([]string, 0, 8)
	if layout != nil {
		candidates = append(candidates, layout.BinDir())
	}
	candidates = append(candidates, filepath.SplitList(os.Getenv("PATH"))...)
	for _, dir := range candidates {
		if strings.TrimSpace(dir) == "" {
			continue
		}
		candidate := filepath.Join(dir, name)
		resolved, err := validateExecutableFile(candidate, userHome)
		if err == nil {
			return resolved, nil
		}
	}
	return "", fmt.Errorf("worker entrypoint %q not found", name)
}

func validateExecutableFile(path, userHome string) (string, error) {
	if err := sandbox.ValidateGrantPath(path, userHome); err != nil {
		return "", fmt.Errorf("forbidden worker entrypoint: %w", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("stat worker entrypoint: %w", err)
	}
	if info.IsDir() || info.Mode()&0o111 == 0 {
		return "", fmt.Errorf("worker entrypoint %q is not executable", path)
	}
	return path, nil
}

func workerBinaryGrants(workerBin, workDir, sandboxRoot string) []sandbox.PathGrant {
	if isCoveredPath(workerBin, workDir) || isCoveredPath(workerBin, sandboxRoot) {
		return nil
	}
	for _, sysDir := range []string{"/bin", "/usr", "/sbin", "/opt/homebrew"} {
		if isCoveredPath(workerBin, sysDir) {
			return nil
		}
	}
	return []sandbox.PathGrant{
		{Path: workerBin, Access: sandbox.AccessReadOnly, Scope: sandbox.ScopeOnce},
	}
}

func isCoveredPath(target, root string) bool {
	if strings.TrimSpace(root) == "" {
		return false
	}
	cleanTarget := filepath.Clean(target)
	cleanRoot := filepath.Clean(root)
	if cleanTarget == cleanRoot {
		return true
	}
	return strings.HasPrefix(cleanTarget, cleanRoot+string(filepath.Separator))
}

func capabilitiesAllowWrite(capabilities []string) bool {
	for _, capName := range capabilities {
		switch strings.ToLower(strings.TrimSpace(capName)) {
		case "workspace_write", "fs_write", "fs.write":
			return true
		}
	}
	return false
}

func pluginSessionID(pluginID string) string {
	var b strings.Builder
	b.WriteString("plugin-")
	for _, r := range strings.ToLower(strings.TrimSpace(pluginID)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('-')
	}
	return b.String()
}

func pluginTrustSubjectPath(pluginID string) string {
	return "plugin://" + strings.TrimSpace(pluginID)
}

func recordToPB(rec installedRecord) *clefpb.PluginEntry {
	return &clefpb.PluginEntry{
		Id:                    rec.Manifest.ID,
		Name:                  rec.Manifest.Name,
		Version:               rec.Manifest.Version,
		Description:           rec.Manifest.Description,
		Author:                rec.Manifest.Author,
		Installed:             true,
		Enabled:               rec.Enabled,
		SignatureVerified:     rec.SignatureVerified,
		SignatureScheme:       rec.SignatureScheme,
		PermissionFingerprint: rec.PermissionFingerprint,
		Capabilities:          slices.Clone(rec.Manifest.Capabilities),
		PendingUpdateVersion:  rec.PendingUpdateVersion,
		PendingCapabilities:   slices.Clone(rec.PendingCapabilities),
		UpdateGrowsAccess:     rec.UpdateGrowsAccess,
		WorkerEntrypoint:      rec.Manifest.WorkerEntrypoint,
		Panels:                panelsToPB(rec.Manifest.Panels),
		InstalledAt:           rec.InstalledAt,
		SourceManifestSha256:  rec.SourceManifestSHA256,
		ConfigSchema:          configSchemaToPB(rec.Manifest.ConfigSchema),
		ConfigValues:          mergedConfigValues(rec.Manifest.ConfigSchema, rec.ConfigValues),
	}
}

func catalogEntryToPB(manifest PluginManifest, manifestSHA string) *clefpb.PluginEntry {
	return &clefpb.PluginEntry{
		Id:                    manifest.ID,
		Name:                  manifest.Name,
		Version:               manifest.Version,
		Description:           manifest.Description,
		Author:                manifest.Author,
		Installed:             false,
		Enabled:               false,
		SignatureVerified:     true,
		SignatureScheme:       SignatureSchemeHybrid,
		PermissionFingerprint: auth.CanonicalPermissionFingerprint(manifest.Capabilities),
		Capabilities:          slices.Clone(manifest.Capabilities),
		WorkerEntrypoint:      manifest.WorkerEntrypoint,
		Panels:                panelsToPB(manifest.Panels),
		SourceManifestSha256:  manifestSHA,
		ConfigSchema:          configSchemaToPB(manifest.ConfigSchema),
		ConfigValues:          defaultConfigValues(manifest.ConfigSchema),
	}
}

func configSchemaToPB(schema []PluginConfigFieldSpec) []*clefpb.PluginConfigFieldSpec {
	if len(schema) == 0 {
		return nil
	}
	out := make([]*clefpb.PluginConfigFieldSpec, 0, len(schema))
	for _, f := range schema {
		out = append(out, &clefpb.PluginConfigFieldSpec{
			Key:            f.Key,
			LabelKey:       f.LabelKey,
			DescriptionKey: f.DescriptionKey,
			Kind:           f.Kind,
			KeychainRef:    f.KeychainRef,
			Required:       f.Required,
			DefaultValue:   f.DefaultValue,
			Placeholder:    f.Placeholder,
			Options:        slices.Clone(f.Options),
		})
	}
	return out
}

func defaultConfigValues(schema []PluginConfigFieldSpec) map[string]string {
	if len(schema) == 0 {
		return nil
	}
	out := make(map[string]string)
	for _, f := range schema {
		if f.Kind == "secret" || f.DefaultValue == "" {
			continue
		}
		out[f.Key] = f.DefaultValue
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func mergedConfigValues(schema []PluginConfigFieldSpec, stored map[string]string) map[string]string {
	out := defaultConfigValues(schema)
	if len(stored) == 0 {
		return out
	}
	if out == nil {
		out = make(map[string]string, len(stored))
	}
	maps.Copy(out, stored)
	return out
}

func retainAllowedConfigValues(schema []PluginConfigFieldSpec, prev map[string]string) map[string]string {
	out := defaultConfigValues(schema)
	if len(prev) == 0 || len(schema) == 0 {
		return out
	}
	byKey := indexConfigSchema(schema)
	if out == nil {
		out = make(map[string]string)
	}
	for k, v := range prev {
		field, ok := byKey[k]
		if !ok || field.Kind == "secret" {
			continue
		}
		out[k] = v
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func mergeAndValidatePluginConfig(schema []PluginConfigFieldSpec, prev, incoming map[string]string) (map[string]string, error) {
	byKey := indexConfigSchema(schema)
	next := retainAllowedConfigValues(schema, prev)
	if next == nil {
		next = make(map[string]string)
	}
	for rawKey, rawVal := range incoming {
		key := strings.TrimSpace(rawKey)
		field, ok := byKey[key]
		if !ok {
			return nil, fmt.Errorf("unknown plugin config field %q", rawKey)
		}
		if field.Kind == "secret" {
			return nil, fmt.Errorf("secret config field %q must be stored in OS Keychain", key)
		}
		val := strings.TrimSpace(rawVal)
		if val == "" {
			delete(next, key)
			continue
		}
		next[key] = val
	}
	if len(next) == 0 {
		return nil, nil
	}
	return next, nil
}

func indexConfigSchema(schema []PluginConfigFieldSpec) map[string]PluginConfigFieldSpec {
	out := make(map[string]PluginConfigFieldSpec, len(schema))
	for _, f := range schema {
		out[f.Key] = f
	}
	return out
}

func panelsToPB(panels []PluginPanelSpec) []*clefpb.PluginPanelDescriptor {
	if len(panels) == 0 {
		return nil
	}
	out := make([]*clefpb.PluginPanelDescriptor, 0, len(panels))
	for _, p := range panels {
		out = append(out, &clefpb.PluginPanelDescriptor{
			Id:              p.ID,
			Title:           p.Title,
			Slot:            p.Slot,
			Summary:         p.Summary,
			A2UiSurfaceJson: p.A2UISurfaceJSON,
			Actions:         slices.Clone(p.Actions),
		})
	}
	return out
}

func cloneRecord(rec installedRecord) installedRecord {
	rec.Manifest = cloneManifest(rec.Manifest)
	rec.PendingCapabilities = slices.Clone(rec.PendingCapabilities)
	rec.ConfigValues = maps.Clone(rec.ConfigValues)
	return rec
}

func cloneManifest(m PluginManifest) PluginManifest {
	m.Capabilities = slices.Clone(m.Capabilities)
	if len(m.ConfigSchema) > 0 {
		schema := make([]PluginConfigFieldSpec, len(m.ConfigSchema))
		for i, f := range m.ConfigSchema {
			f.Options = slices.Clone(f.Options)
			schema[i] = f
		}
		m.ConfigSchema = schema
	}
	if len(m.Panels) == 0 {
		m.Panels = nil
		return m
	}
	panels := make([]PluginPanelSpec, len(m.Panels))
	for i, p := range m.Panels {
		p.Actions = slices.Clone(p.Actions)
		panels[i] = p
	}
	m.Panels = panels
	return m
}

func writeFileAtomic0600(path string, data []byte) error {
	return writeFileAtomicWithMode(path, data, 0o600)
}

func writeFileAtomicWithMode(path string, data []byte, mode os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmpFile, err := os.CreateTemp(dir, ".solir-plugins-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	committed := false
	defer func() {
		if !committed {
			_ = tmpFile.Close()
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmpFile.Chmod(mode); err != nil {
		return err
	}
	if _, err := tmpFile.Write(data); err != nil {
		return err
	}
	if err := tmpFile.Sync(); err != nil {
		return err
	}
	if err := tmpFile.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	committed = true
	return nil
}
