package tools

import (
	"os"
	"path/filepath"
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
	for _, d := range dirs {
		if d == bundleBinDir {
			hasBundleDir = true
			break
		}
	}
	if !hasBundleDir {
		t.Fatalf("expected %q in host search dirs, got %v", bundleBinDir, dirs)
	}
}
