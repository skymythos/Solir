package tools

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func TestZeroSilentScanAndOptInDiscoveryAndOverride(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	mgr, err := OpenManager(solirHome, userHome, policy)
	if err != nil {
		t.Fatal(err)
	}

	// Put a fake `claude` binary inside host ~/.local/bin and auth inside ~/.claude
	hostBinDir := filepath.Join(userHome, ".local", "bin")
	_ = os.MkdirAll(hostBinDir, 0o700)
	fakeClaude := filepath.Join(hostBinDir, "claude")
	_ = os.WriteFile(fakeClaude, []byte("#!/bin/sh\necho 1.0.0\n"), 0o755)
	_ = os.MkdirAll(filepath.Join(userHome, ".claude"), 0o700)
	_ = os.WriteFile(filepath.Join(userHome, ".claude", ".credentials.json"), []byte(`{}`), 0o600)

	// 1. Before user grants DiscoveryAccess, host CLI & auth MUST NOT be detected
	res0 := mgr.List()
	if res0.DiscoveryEnabled {
		t.Fatalf("expected discovery disabled initially")
	}
	for _, entry := range res0.Tools {
		if entry.ID == "claude" && (entry.Installed || entry.Authenticated) {
			t.Fatalf("silent host scan leaked claude before user opt-in: %+v", entry)
		}
	}

	// 2. Manual binary path override works without host discovery
	if err := mgr.SetCustomPath("claude", fakeClaude); err != nil {
		t.Fatal(err)
	}
	res1 := mgr.List()
	foundOverride := false
	for _, entry := range res1.Tools {
		if entry.ID == "claude" && entry.Installed && entry.Source == SourceCustomPath && entry.BinaryPath == fakeClaude {
			foundOverride = true
		}
	}
	if !foundOverride {
		t.Fatalf("expected manual custom path override to take effect")
	}

	// 3. Clearing override + granting opt-in DiscoveryAccess detects host CLI & auth
	_ = mgr.SetCustomPath("claude", "")
	if _, err := policy.SetDiscovery(true, true); err != nil {
		t.Fatal(err)
	}
	res2 := mgr.List()
	if !res2.DiscoveryEnabled {
		t.Fatalf("expected discovery enabled after consent")
	}
	foundHost := false
	for _, entry := range res2.Tools {
		if entry.ID == "claude" && entry.Installed && entry.Source == SourceHost && entry.Authenticated {
			foundHost = true
		}
	}
	if !foundHost {
		t.Fatalf("expected host claude + auth to be detected once DiscoveryAccess granted")
	}
}

func TestExplicitEnvCodexBinHonoredWithoutDiscovery(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	mgr, err := OpenManager(solirHome, userHome, policy)
	if err != nil {
		t.Fatal(err)
	}
	codexDir := filepath.Join(t.TempDir(), "codex-cli")
	if err := os.MkdirAll(codexDir, 0o700); err != nil {
		t.Fatal(err)
	}
	codexBin := filepath.Join(codexDir, "codex")
	if err := os.WriteFile(codexBin, []byte("#!/bin/sh\necho 0.1.0\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SOLIR_CODEX_BIN", codexBin)

	res := mgr.List()
	if res.DiscoveryEnabled {
		t.Fatal("expected discovery to remain disabled")
	}
	var matched bool
	for _, entry := range res.Tools {
		if entry.ID == "codex" && entry.Installed && entry.Source == SourceCustomPath && entry.BinaryPath == codexBin {
			matched = true
		}
	}
	if !matched {
		t.Fatalf("expected SOLIR_CODEX_BIN to resolve codex without DiscoveryAccess, got %+v", res.Tools)
	}
}

func TestOptInDiscoveryFindsUserApplicationsChatGPTCodexBundle(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	t.Setenv("PATH", t.TempDir())
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	mgr, err := OpenManager(solirHome, userHome, policy)
	if err != nil {
		t.Fatal(err)
	}
	bundleBinDir := filepath.Join(userHome, "Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin")
	if err := os.MkdirAll(bundleBinDir, 0o700); err != nil {
		t.Fatal(err)
	}
	bundleCodex := filepath.Join(bundleBinDir, "codex")
	if err := os.WriteFile(bundleCodex, []byte("#!/bin/sh\necho codex-cli 0.177.1\n"), 0o700); err != nil {
		t.Fatal(err)
	}

	resBefore := mgr.List()
	for _, entry := range resBefore.Tools {
		if entry.ID == "codex" && entry.Installed {
			t.Fatalf("unexpected codex detection before opt-in consent: %+v", entry)
		}
	}

	if _, err := policy.SetDiscovery(true, false); err != nil {
		t.Fatal(err)
	}
	dirs := mgr.collectHostSearchDirs()
	var hasBundleDir bool
	if slices.Contains(dirs, bundleBinDir) {
		hasBundleDir = true
	}
	if !hasBundleDir {
		t.Fatalf("expected %q in host search dirs, got %v", bundleBinDir, dirs)
	}
}

func TestProviderDiscoveryAndProfileBoundLogin(t *testing.T) {
	solirHome, userHome := t.TempDir(), t.TempDir()
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	manager, err := OpenManager(solirHome, userHome, policy)
	if err != nil {
		t.Fatal(err)
	}
	layout, err := policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"SOLIR_GROK_BIN", "SOLIR_DSH_BIN", "SOLIR_QWEN_BIN"} {
		t.Setenv(key, "")
	}
	grok := filepath.Join(userHome, ".grok", "bin", "grok")
	writeFakeToolBinary(t, grok, "grok 0.2.95")
	writeFakeToolBinary(t, filepath.Join(layout.BinDir(), "dsh"), "dsh 0.2.2")
	writeFakeToolBinary(t, filepath.Join(layout.BinDir(), "qwen"), "qwen 0.18.0")
	login := func(home string) {
		t.Helper()
		for _, name := range []string{".grok/auth.json", ".dsh/.credentials.yaml"} {
			path := filepath.Join(home, name)
			if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte("fixture"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	login(userHome)
	before := manager.List()
	if findToolEntry(t, before, "grok").Installed {
		t.Fatal("Grok discovered before opt-in")
	}
	for _, name := range []string{"qwen", "dsh"} {
		entry := findToolEntry(t, before, name)
		if !entry.Installed || entry.Source != SourceSandbox || entry.CapabilityTier != "tier1_acp" {
			t.Fatalf("missing sandbox provider %s", name)
		}
	}
	if _, err := policy.SetDiscovery(true, true); err != nil {
		t.Fatal(err)
	}
	host := manager.List()
	entry := findToolEntry(t, host, "grok")
	if !slices.ContainsFunc(entry.Candidates, func(c RuntimeCandidate) bool {
		return c.BinaryPath == grok && c.Source == SourceHost && c.CapabilityTier == "tier1_acp"
	}) {
		t.Fatal("standalone Grok not found")
	}
	if entry.Authenticated || findToolEntry(t, host, "dsh").Authenticated {
		t.Fatal("host credential reported as a profile login")
	}
	login(layout.ProfileHome("default"))
	isolated := manager.List()
	if !findToolEntry(t, isolated, "grok").Authenticated || !findToolEntry(t, isolated, "dsh").Authenticated {
		t.Fatal("isolated profile login not found")
	}
}
