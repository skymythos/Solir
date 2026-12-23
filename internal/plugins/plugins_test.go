package plugins

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/cloudflare/circl/sign/mldsa/mldsa87"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type stubMLDSA87Verifier struct {
	allow bool
	calls int
}

func (s *stubMLDSA87Verifier) VerifyMLDSA87(pubKey, message, sig []byte) bool {
	s.calls++
	return s.allow && len(pubKey) == MLDSA87PubKeyBytes && len(message) > 0 && len(sig) == MLDSA87SigBytes
}

func newTestKeyMaterial(seedLabel string) (ed25519.PrivateKey, *mldsa87.PrivateKey) {
	edSeed := sha256.Sum256([]byte("ed25519|" + seedLabel))
	edPriv := ed25519.NewKeyFromSeed(edSeed[:])
	mlSeed := sha256.Sum256([]byte("mldsa87|" + seedLabel))
	_, mlPriv := GenerateDeterministicMLDSA87Key(mlSeed)
	return edPriv, mlPriv
}

func openTestRegistry(t *testing.T, mlVerifier MLDSA87Verifier) (*Registry, *auth.TrustLedger, string) {
	t.Helper()
	solirHome := t.TempDir()
	ledger, err := auth.OpenTrustLedger(solirHome)
	if err != nil {
		t.Fatalf("OpenTrustLedger: %v", err)
	}
	layout, err := sandbox.NewLayout(t.TempDir())
	if err != nil {
		t.Fatalf("sandbox.NewLayout: %v", err)
	}
	reg, err := OpenRegistry(RegistryConfig{
		SolirHome:       solirHome,
		TrustLedger:     ledger,
		SandboxDriver:   sandbox.NewDefaultDriver(),
		SandboxLayout:   layout,
		UserHome:        t.TempDir(),
		MLDSA87Verifier: mlVerifier,
	})
	if err != nil {
		t.Fatalf("OpenRegistry: %v", err)
	}
	return reg, ledger, solirHome
}

func installSignedManifest(
	t *testing.T,
	reg *Registry,
	edPriv ed25519.PrivateKey,
	mlPriv *mldsa87.PrivateKey,
	manifest PluginManifest,
) (*clefpb.PluginEntry, SignedBundle) {
	t.Helper()
	bundle, err := SignLocalBundle(edPriv, mlPriv, manifest)
	if err != nil {
		t.Fatalf("SignLocalBundle(%s): %v", manifest.ID, err)
	}
	fp := auth.CanonicalPermissionFingerprint(manifest.Capabilities)
	entry, err := reg.Install(&clefpb.PluginInstallRequest{
		PluginId:           manifest.ID,
		ManifestJson:       bundle.ManifestJSON,
		Ed25519SigHex:      bundle.Ed25519SigHex,
		MlDsa_87SigHex:     bundle.MLDSA87SigHex,
		Ed25519PubHex:      bundle.Ed25519PubHex,
		MlDsa_87PubHex:     bundle.MLDSA87PubHex,
		ConsentFingerprint: fp,
	})
	if err != nil {
		t.Fatalf("Install(%s): %v", manifest.ID, err)
	}
	return entry, bundle
}

func findPluginEntry(entries []*clefpb.PluginEntry, id string) *clefpb.PluginEntry {
	for _, entry := range entries {
		if entry.GetId() == id {
			return entry
		}
	}
	return nil
}

func flipFirstHexByte(t *testing.T, rawHex string) string {
	t.Helper()
	buf, err := hex.DecodeString(rawHex)
	if err != nil {
		t.Fatalf("decode hex: %v", err)
	}
	buf[0] ^= 0xff
	return hex.EncodeToString(buf)
}

func TestBuiltinCatalogAndInstallByCatalogID(t *testing.T) {
	bundles := BuiltinCatalogBundles()
	if len(bundles) != 9 {
		t.Fatalf("expected 9 builtin catalog bundles, got %d", len(bundles))
	}
	wantSlots := map[string]string{
		"solir.git-worktree-lens":     PanelSlotWorkbenchTab,
		"solir.security-posture-card": PanelSlotSettingsCard,
		"solir.benchmark-runner":      PanelSlotSidebarTab,
		"solir.github":                PanelSlotWorkbenchTab,
		"solir.feishu":                PanelSlotSettingsCard,
		"solir.lark":                  PanelSlotSettingsCard,
		"solir.slack":                 PanelSlotSettingsCard,
		"solir.dingtalk":              PanelSlotSettingsCard,
	}
	for id, wantSlot := range wantSlots {
		bundle, ok := LookupCatalogBundle(id)
		if !ok {
			t.Fatalf("expected builtin catalog entry %q", id)
		}
		manifest, sha, err := VerifyDualSignature(bundle, nil)
		if err != nil {
			t.Fatalf("VerifyDualSignature(%q): %v", id, err)
		}
		if manifest.Version != "1.0.0" || len(sha) != 64 || len(manifest.Panels) != 1 || manifest.Panels[0].Slot != wantSlot {
			t.Fatalf("unexpected catalog manifest for %q: %+v", id, manifest)
		}
		if !json.Valid([]byte(manifest.Panels[0].A2UISurfaceJSON)) {
			t.Fatalf("invalid A2UISurfaceJSON for %q", id)
		}
	}

	reg, ledger, solirHome := openTestRegistry(t, nil)
	lens := findPluginEntry(reg.List(), "solir.git-worktree-lens")
	if lens == nil || lens.GetInstalled() || !lens.GetSignatureVerified() {
		t.Fatalf("unexpected uninstalled catalog entry: %+v", lens)
	}
	installed, err := reg.Install(&clefpb.PluginInstallRequest{
		PluginId:           "solir.git-worktree-lens",
		ConsentFingerprint: lens.GetPermissionFingerprint(),
	})
	if err != nil {
		t.Fatalf("Install catalog plugin: %v", err)
	}
	if !installed.GetInstalled() || !installed.GetEnabled() || installed.GetSignatureScheme() != SignatureSchemeHybrid {
		t.Fatalf("unexpected installed plugin state: %+v", installed)
	}
	if err := ledger.RequireTrusted(
		"solir.git-worktree-lens",
		auth.TrustKindPluginManifest,
		pluginTrustSubjectPath("solir.git-worktree-lens"),
		installed.GetSourceManifestSha256(),
		installed.GetCapabilities(),
	); err != nil {
		t.Fatalf("expected TrustLedger entry to be trusted: %v", err)
	}
	info, err := os.Stat(filepath.Join(solirHome, "meta", "plugins.json"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("expected 0600 plugins.json, stat err=%v mode=%v", err, info)
	}
	if len(reg.List()) != len(bundles) {
		t.Fatalf("expected merged List without duplicates to stay length %d, got %d", len(bundles), len(reg.List()))
	}
}

func TestCanonicalManifestDeterminismAndCustomMLDSAVerifier(t *testing.T) {
	manifestA := PluginManifest{
		ID:           "acme.ordered",
		Name:         "Ordered",
		Version:      "1.0.0",
		Capabilities: []string{"Workspace_Read", "git_status", "workspace_read"},
		Panels: []PluginPanelSpec{
			{ID: "p-b", Title: "B", Slot: PanelSlotSettingsCard, Actions: []string{"z", "a", "a"}},
			{ID: "p-a", Title: "A", Slot: PanelSlotSidebarTab, Actions: []string{"run"}},
		},
	}
	manifestB := PluginManifest{
		ID:           " acme.ordered ",
		Name:         "Ordered",
		Version:      "1.0.0",
		Capabilities: []string{"git_status", "workspace_read"},
		Panels: []PluginPanelSpec{
			{ID: "p-a", Title: "A", Slot: PanelSlotSidebarTab, Actions: []string{"run"}},
			{ID: "p-b", Title: "B", Slot: PanelSlotSettingsCard, Actions: []string{"a", "z"}},
		},
	}
	bytesA, err := CanonicalManifestBytes(manifestA)
	if err != nil {
		t.Fatalf("CanonicalManifestBytes A: %v", err)
	}
	bytesB, err := CanonicalManifestBytes(manifestB)
	if err != nil {
		t.Fatalf("CanonicalManifestBytes B: %v", err)
	}
	if string(bytesA) != string(bytesB) {
		t.Fatalf("canonical manifest bytes diverged:\nA=%s\nB=%s", bytesA, bytesB)
	}

	verifier := &stubMLDSA87Verifier{allow: true}
	reg, _, _ := openTestRegistry(t, verifier)
	edPriv, mlPriv := newTestKeyMaterial("custom-verifier")
	entry, _ := installSignedManifest(t, reg, edPriv, mlPriv, manifestA)
	if entry.GetId() != "acme.ordered" || verifier.calls != 1 {
		t.Fatalf("expected custom MLDSA87Verifier call count 1, got entry=%+v calls=%d", entry, verifier.calls)
	}
}

func TestDualSignatureAndConsentVerificationFailClosed(t *testing.T) {
	edPriv, mlPriv := newTestKeyMaterial("publisher-alpha")
	_, otherMLPriv := newTestKeyMaterial("publisher-beta")
	otherMLPub, err := marshalMLDSA87PublicKey(otherMLPriv)
	if err != nil {
		t.Fatalf("marshalMLDSA87PublicKey: %v", err)
	}
	manifest := PluginManifest{
		ID:           "acme.code-metrics",
		Name:         "Code Metrics",
		Version:      "1.0.0",
		Capabilities: []string{"workspace_read", "git_status"},
	}
	bundle, err := SignLocalBundle(edPriv, mlPriv, manifest)
	if err != nil {
		t.Fatalf("SignLocalBundle: %v", err)
	}

	cases := []struct {
		name   string
		mutate func(SignedBundle) SignedBundle
		ml     MLDSA87Verifier
	}{
		{
			name: "tampered-manifest",
			mutate: func(b SignedBundle) SignedBundle {
				b.ManifestJSON = strings.Replace(b.ManifestJSON, "1.0.0", "1.0.1", 1)
				return b
			},
		},
		{
			name: "bad-ed25519-sig",
			mutate: func(b SignedBundle) SignedBundle {
				b.Ed25519SigHex = flipFirstHexByte(t, b.Ed25519SigHex)
				return b
			},
		},
		{
			name: "bad-mldsa-sig",
			mutate: func(b SignedBundle) SignedBundle {
				b.MLDSA87SigHex = flipFirstHexByte(t, b.MLDSA87SigHex)
				return b
			},
		},
		{
			name: "wrong-mldsa-pubkey",
			mutate: func(b SignedBundle) SignedBundle {
				b.MLDSA87PubHex = hex.EncodeToString(otherMLPub)
				return b
			},
		},
		{
			name: "short-mldsa-sig",
			mutate: func(b SignedBundle) SignedBundle {
				b.MLDSA87SigHex = b.MLDSA87SigHex[:64]
				return b
			},
		},
		{
			name: "short-mldsa-pub",
			mutate: func(b SignedBundle) SignedBundle {
				b.MLDSA87PubHex = b.MLDSA87PubHex[:64]
				return b
			},
		},
		{
			name:   "rejecting-mldsa-verifier",
			mutate: func(b SignedBundle) SignedBundle { return b },
			ml:     &stubMLDSA87Verifier{allow: false},
		},
	}
	for _, tc := range cases {
		if _, _, err := VerifyDualSignature(tc.mutate(bundle), tc.ml); err == nil {
			t.Fatalf("case %s: expected VerifyDualSignature to fail closed", tc.name)
		}
	}

	reg, _, _ := openTestRegistry(t, nil)
	for _, badFP := range []string{"", "0000000000000000000000000000000000000000000000000000000000000000"} {
		if _, err := reg.Install(&clefpb.PluginInstallRequest{
			PluginId:           manifest.ID,
			ManifestJson:       bundle.ManifestJSON,
			Ed25519SigHex:      bundle.Ed25519SigHex,
			MlDsa_87SigHex:     bundle.MLDSA87SigHex,
			Ed25519PubHex:      bundle.Ed25519PubHex,
			MlDsa_87PubHex:     bundle.MLDSA87PubHex,
			ConsentFingerprint: badFP,
		}); err == nil {
			t.Fatalf("expected consent fingerprint %q to fail closed", badFP)
		}
	}
}

func TestUpdateBlocksPrivilegeEscalationUntilReconsent(t *testing.T) {
	edPriv, mlPriv := newTestKeyMaterial("publisher-escalation")
	reg, ledger, solirHome := openTestRegistry(t, nil)

	manifestV1 := PluginManifest{
		ID:           "acme.linter",
		Name:         "Acme Linter",
		Version:      "1.0.0",
		Capabilities: []string{"workspace_read", "git_status"},
	}
	installSignedManifest(t, reg, edPriv, mlPriv, manifestV1)

	manifestV2 := PluginManifest{
		ID:           "acme.linter",
		Name:         "Acme Linter",
		Version:      "2.0.0",
		Capabilities: []string{"workspace_read", "git_status", "network_egress"},
	}
	bundleV2, err := SignLocalBundle(edPriv, mlPriv, manifestV2)
	if err != nil {
		t.Fatalf("SignLocalBundle v2: %v", err)
	}
	_, updateErr := reg.Update(&clefpb.PluginUpdateRequest{
		PluginId:          manifestV2.ID,
		ManifestJson:      bundleV2.ManifestJSON,
		Ed25519SigHex:     bundleV2.Ed25519SigHex,
		MlDsa_87SigHex:    bundleV2.MLDSA87SigHex,
		Ed25519PubHex:     bundleV2.Ed25519PubHex,
		MlDsa_87PubHex:    bundleV2.MLDSA87PubHex,
		ReconsentApproved: false,
	})
	if updateErr == nil || !strings.Contains(updateErr.Error(), "explicit re-consent required") {
		t.Fatalf("expected re-consent error on capability growth, got %v", updateErr)
	}

	reloaded, err := OpenRegistry(RegistryConfig{SolirHome: solirHome, TrustLedger: ledger})
	if err != nil {
		t.Fatalf("reload OpenRegistry: %v", err)
	}
	pending := findPluginEntry(reloaded.List(), manifestV1.ID)
	wantPendingCaps := []string{"git_status", "network_egress", "workspace_read"}
	if pending == nil || pending.GetVersion() != "1.0.0" || !pending.GetUpdateGrowsAccess() ||
		pending.GetPendingUpdateVersion() != "2.0.0" || !slices.Equal(pending.GetPendingCapabilities(), wantPendingCaps) {
		t.Fatalf("unexpected pending growth state: %+v", pending)
	}

	fpV1 := auth.CanonicalPermissionFingerprint(manifestV1.Capabilities)
	if _, err := reloaded.Update(&clefpb.PluginUpdateRequest{
		PluginId:           manifestV2.ID,
		ManifestJson:       bundleV2.ManifestJSON,
		Ed25519SigHex:      bundleV2.Ed25519SigHex,
		MlDsa_87SigHex:     bundleV2.MLDSA87SigHex,
		Ed25519PubHex:      bundleV2.Ed25519PubHex,
		MlDsa_87PubHex:     bundleV2.MLDSA87PubHex,
		ReconsentApproved:  true,
		ConsentFingerprint: fpV1,
	}); err == nil {
		t.Fatal("expected stale consent fingerprint to fail even with ReconsentApproved=true")
	}

	fpV2 := auth.CanonicalPermissionFingerprint(manifestV2.Capabilities)
	applied, err := reloaded.Update(&clefpb.PluginUpdateRequest{
		PluginId:           manifestV2.ID,
		ManifestJson:       bundleV2.ManifestJSON,
		Ed25519SigHex:      bundleV2.Ed25519SigHex,
		MlDsa_87SigHex:     bundleV2.MLDSA87SigHex,
		Ed25519PubHex:      bundleV2.Ed25519PubHex,
		MlDsa_87PubHex:     bundleV2.MLDSA87PubHex,
		ReconsentApproved:  true,
		ConsentFingerprint: fpV2,
	})
	if err != nil {
		t.Fatalf("Update v2 with matching re-consent: %v", err)
	}
	if applied.GetVersion() != "2.0.0" || applied.GetUpdateGrowsAccess() || applied.GetPendingUpdateVersion() != "" {
		t.Fatalf("unexpected applied v2 entry: %+v", applied)
	}
}

func TestUpdateSubsetCapabilitiesAppliesCleanly(t *testing.T) {
	edPriv, mlPriv := newTestKeyMaterial("publisher-subset")
	reg, ledger, _ := openTestRegistry(t, nil)

	manifestV1 := PluginManifest{
		ID:           "acme.formatter",
		Name:         "Acme Formatter",
		Version:      "1.0.0",
		Capabilities: []string{"workspace_read", "git_status"},
	}
	installSignedManifest(t, reg, edPriv, mlPriv, manifestV1)
	if _, err := reg.Toggle(manifestV1.ID, false); err != nil {
		t.Fatalf("Toggle(false): %v", err)
	}

	manifestV2 := PluginManifest{
		ID:           "acme.formatter",
		Name:         "Acme Formatter",
		Version:      "1.1.0",
		Capabilities: []string{"workspace_read"},
	}
	bundleV2, err := SignLocalBundle(edPriv, mlPriv, manifestV2)
	if err != nil {
		t.Fatalf("SignLocalBundle v2: %v", err)
	}
	applied, err := reg.Update(&clefpb.PluginUpdateRequest{
		PluginId:          manifestV2.ID,
		ManifestJson:      bundleV2.ManifestJSON,
		Ed25519SigHex:     bundleV2.Ed25519SigHex,
		MlDsa_87SigHex:    bundleV2.MLDSA87SigHex,
		Ed25519PubHex:     bundleV2.Ed25519PubHex,
		MlDsa_87PubHex:    bundleV2.MLDSA87PubHex,
		ReconsentApproved: false,
	})
	if err != nil {
		t.Fatalf("subset Update failed: %v", err)
	}
	if applied.GetVersion() != "1.1.0" || applied.GetEnabled() || applied.GetUpdateGrowsAccess() {
		t.Fatalf("unexpected subset update entry: %+v", applied)
	}
	if err := ledger.RequireTrusted(
		manifestV2.ID,
		auth.TrustKindPluginManifest,
		pluginTrustSubjectPath(manifestV2.ID),
		applied.GetSourceManifestSha256(),
		applied.GetCapabilities(),
	); err != nil {
		t.Fatalf("expected TrustLedger updated for subset update: %v", err)
	}
}

func TestToggleRemoveAndPersistenceAcrossReload(t *testing.T) {
	edPriv, mlPriv := newTestKeyMaterial("publisher-lifecycle")
	reg, ledger, solirHome := openTestRegistry(t, nil)

	manifest := PluginManifest{
		ID:           "acme.lifecycle",
		Name:         "Lifecycle Plugin",
		Version:      "1.0.0",
		Capabilities: []string{"workspace_read"},
	}
	installed, _ := installSignedManifest(t, reg, edPriv, mlPriv, manifest)

	toggledOff, err := reg.Toggle(manifest.ID, false)
	if err != nil || toggledOff.GetEnabled() {
		t.Fatalf("Toggle(false): entry=%+v err=%v", toggledOff, err)
	}
	reloaded, err := OpenRegistry(RegistryConfig{SolirHome: solirHome, TrustLedger: ledger})
	if err != nil {
		t.Fatalf("reload OpenRegistry: %v", err)
	}
	reloadedEntry := findPluginEntry(reloaded.List(), manifest.ID)
	if reloadedEntry == nil || !reloadedEntry.GetInstalled() || reloadedEntry.GetEnabled() {
		t.Fatalf("expected persisted disabled plugin across reload, got %+v", reloadedEntry)
	}

	removed, err := reloaded.Remove(manifest.ID)
	if err != nil || !removed {
		t.Fatalf("Remove: removed=%v err=%v", removed, err)
	}
	removedAgain, err := reloaded.Remove(manifest.ID)
	if err != nil || removedAgain {
		t.Fatalf("second Remove should return (false, nil), got (%v, %v)", removedAgain, err)
	}
	eval := ledger.Evaluate(
		manifest.ID,
		auth.TrustKindPluginManifest,
		pluginTrustSubjectPath(manifest.ID),
		installed.GetSourceManifestSha256(),
		installed.GetCapabilities(),
	)
	if eval.Status != auth.TrustStatusRevoked {
		t.Fatalf("expected TrustLedger status revoked after Remove, got %s", eval.Status)
	}
	if findPluginEntry(reloaded.List(), manifest.ID) != nil {
		t.Fatal("expected removed non-catalog plugin to disappear from List")
	}
}

func TestRunWorkerSandboxedExecutionAndGuards(t *testing.T) {
	edPriv, mlPriv := newTestKeyMaterial("publisher-worker")
	reg, ledger, _ := openTestRegistry(t, nil)

	workDir := filepath.Join(t.TempDir(), "workspace")
	if err := os.MkdirAll(workDir, 0o700); err != nil {
		t.Fatalf("mkdir workspace: %v", err)
	}
	workerScript := filepath.Join(workDir, "worker.sh")
	scriptBody := "#!/bin/sh\nprintf 'plugin=%s arg=%s\\n' \"$SOLIR_PLUGIN_ID\" \"$1\"\nprintf 'diag-ok\\n' >&2\n"
	if err := os.WriteFile(workerScript, []byte(scriptBody), 0o700); err != nil {
		t.Fatalf("write worker script: %v", err)
	}

	manifest := PluginManifest{
		ID:               "acme.sandbox-worker",
		Name:             "Sandbox Worker",
		Version:          "1.2.3",
		Capabilities:     []string{"workspace_read", "sandbox_exec"},
		WorkerEntrypoint: workerScript,
	}
	installed, _ := installSignedManifest(t, reg, edPriv, mlPriv, manifest)

	stdout, stderr, err := reg.RunWorker(context.Background(), manifest.ID, workDir, []string{"hello-solir"})
	if err != nil {
		t.Fatalf("RunWorker: %v (stdout=%q stderr=%q)", err, stdout, stderr)
	}
	if !strings.Contains(stdout, "plugin=acme.sandbox-worker arg=hello-solir") || !strings.Contains(stderr, "diag-ok") {
		t.Fatalf("unexpected worker output stdout=%q stderr=%q", stdout, stderr)
	}

	protectedDir := filepath.Join(reg.userHome, ".ssh")
	if _, _, err := reg.RunWorker(context.Background(), manifest.ID, protectedDir, nil); err == nil {
		t.Fatal("expected protected workDir to fail closed")
	}
	if _, err := reg.Toggle(manifest.ID, false); err != nil {
		t.Fatalf("Toggle(false): %v", err)
	}
	if _, _, err := reg.RunWorker(context.Background(), manifest.ID, workDir, []string{"blocked"}); err == nil {
		t.Fatal("expected disabled plugin worker to fail closed")
	}
	if _, err := reg.Toggle(manifest.ID, true); err != nil {
		t.Fatalf("Toggle(true): %v", err)
	}
	if _, err := ledger.SetTrust(
		manifest.ID,
		auth.TrustKindPluginManifest,
		pluginTrustSubjectPath(manifest.ID),
		installed.GetSourceManifestSha256(),
		false,
		installed.GetCapabilities(),
	); err != nil {
		t.Fatalf("revoke in TrustLedger: %v", err)
	}
	if _, _, err := reg.RunWorker(context.Background(), manifest.ID, workDir, []string{"revoked"}); err == nil {
		t.Fatal("expected revoked plugin worker to fail closed")
	}
}

func TestBuiltinCatalogWorkersExecuteInSandboxAndDetectTampering(t *testing.T) {
	reg, _, solirHome := openTestRegistry(t, nil)
	workDir := filepath.Join(t.TempDir(), "workspace")
	if err := os.MkdirAll(workDir, 0o700); err != nil {
		t.Fatalf("mkdir workspace: %v", err)
	}
	if err := os.WriteFile(filepath.Join(workDir, "sample.txt"), []byte("hello"), 0o600); err != nil {
		t.Fatalf("write sample file: %v", err)
	}

	cases := []struct {
		pluginID string
		action   string
		wantText string
	}{
		{"solir.git-worktree-lens", "refresh_worktrees", `"plugin":"solir.git-worktree-lens"`},
		{"solir.security-posture-card", "refresh_posture", `"signature_scheme":"ed25519+ml-dsa-87"`},
		{"solir.benchmark-runner", "run_benchmark", `"status":"completed"`},
	}

	for _, tc := range cases {
		entry := findPluginEntry(reg.List(), tc.pluginID)
		if entry == nil {
			t.Fatalf("missing catalog entry %q", tc.pluginID)
		}
		if _, err := reg.Install(&clefpb.PluginInstallRequest{
			PluginId:           tc.pluginID,
			ConsentFingerprint: entry.GetPermissionFingerprint(),
		}); err != nil {
			t.Fatalf("Install(%s): %v", tc.pluginID, err)
		}
		ctx := WithWorkerEnv(context.Background(), map[string]string{
			"SOLIR_PLUGIN_ACTION": tc.action,
		})
		stdout, stderr, err := reg.RunWorker(ctx, tc.pluginID, workDir, []string{tc.action})
		if err != nil {
			t.Fatalf("RunWorker(%s): %v (stdout=%q stderr=%q)", tc.pluginID, err, stdout, stderr)
		}
		if !strings.Contains(stdout, tc.wantText) || !strings.Contains(stdout, "SOLIR_A2UI_JSON:") {
			t.Fatalf("unexpected stdout for %s: %q", tc.pluginID, stdout)
		}
	}

	workerPath := filepath.Join(solirHome, "plugins", "solir.git-worktree-lens", "worker.sh")
	if err := os.WriteFile(workerPath, []byte("#!/bin/sh\necho tampered\n"), 0o700); err != nil {
		t.Fatalf("tamper worker script: %v", err)
	}
	if _, _, err := reg.RunWorker(context.Background(), "solir.git-worktree-lens", workDir, []string{"refresh_worktrees"}); err == nil {
		t.Fatal("expected tampered builtin worker script to fail SHA-256 verification")
	}
}

func TestRegistryConcurrentReadsAndCorruptedFileFailsLoudly(t *testing.T) {
	reg, _, solirHome := openTestRegistry(t, nil)
	edPriv, mlPriv := newTestKeyMaterial("publisher-declarative")
	declarativeManifest := PluginManifest{
		ID:           "acme.declarative-only",
		Name:         "Declarative Only",
		Version:      "1.0.0",
		Capabilities: []string{"workspace_read"},
	}
	installSignedManifest(t, reg, edPriv, mlPriv, declarativeManifest)
	if _, _, err := reg.RunWorker(context.Background(), declarativeManifest.ID, t.TempDir(), nil); err == nil {
		t.Fatal("expected declarative plugin without WorkerEntrypoint to fail closed")
	}

	wantListLen := len(BuiltinCatalogBundles()) + 1
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if len(reg.List()) != wantListLen {
				t.Errorf("expected %d entries in List", wantListLen)
			}
		})
	}
	wg.Wait()

	if err := os.WriteFile(filepath.Join(solirHome, "meta", "plugins.json"), []byte("{bad-json"), 0o600); err != nil {
		t.Fatalf("write corrupt plugins.json: %v", err)
	}
	if _, err := OpenRegistry(RegistryConfig{SolirHome: solirHome}); err == nil {
		t.Fatal("expected corrupted plugins.json to fail loudly")
	}
}
