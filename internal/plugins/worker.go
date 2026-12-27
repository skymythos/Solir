package plugins

import (
	"bytes"
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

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
	if len(rec.Manifest.Viewers) > 0 && (len(rec.Manifest.Panels) == 0 || !permitsViewerPanel(rec.Manifest)) {
		return "", "", errors.New("a file viewer requires explicit document access")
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
	if err := statefile.Write(targetPath, scriptBytes, 0o700); err != nil {
		return fmt.Errorf("materialize builtin plugin worker: %w", err)
	}
	return verifyWorkerSHA256(targetPath, scriptSHA)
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
