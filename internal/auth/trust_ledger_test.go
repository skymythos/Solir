package auth

import (
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
)

func TestTrustLedgerFailClosedLifecycleAndPersistence(t *testing.T) {
	home := t.TempDir()
	ledger, err := OpenTrustLedger(home)
	if err != nil {
		t.Fatalf("OpenTrustLedger: %v", err)
	}

	scriptV1 := []byte("#!/bin/sh\necho hello\n")
	hashV1 := ComputeContentSHA256(scriptV1)
	if len(hashV1) != 64 {
		t.Fatalf("expected 64-char sha256 hex, got %q", hashV1)
	}

	evalUntrusted := ledger.Evaluate("hook-pre-commit", TrustKindLifecycleHook, "/repo/.solir/pre.sh", hashV1, []string{"fs.read"})
	if evalUntrusted.Status != TrustStatusUntrusted {
		t.Fatalf("expected untrusted status, got %s", evalUntrusted.Status)
	}
	if err := ledger.RequireTrusted("hook-pre-commit", TrustKindLifecycleHook, "/repo/.solir/pre.sh", hashV1, []string{"fs.read"}); err == nil {
		t.Fatal("expected RequireTrusted to fail closed for untrusted entry")
	}

	saved, err := ledger.SetTrust("hook-pre-commit", TrustKindLifecycleHook, "/repo/.solir/pre.sh", hashV1, true, []string{" FS.Write ", "fs.read", "fs.write"})
	if err != nil {
		t.Fatalf("SetTrust(true): %v", err)
	}
	if saved.Status != TrustStatusTrusted || saved.TrustedSHA256 != hashV1 {
		t.Fatalf("unexpected trusted entry: %+v", saved)
	}
	wantCaps := []string{"fs.read", "fs.write"}
	if !slices.Equal(saved.Capabilities, wantCaps) {
		t.Fatalf("expected normalized caps %v, got %v", wantCaps, saved.Capabilities)
	}

	ledgerPath := filepath.Join(home, "meta", "trust_ledger.json")
	info, err := os.Stat(ledgerPath)
	if err != nil {
		t.Fatalf("stat trust_ledger.json: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("expected 0600 permissions on trust_ledger.json, got %o", info.Mode().Perm())
	}

	if err := ledger.RequireTrusted("hook-pre-commit", TrustKindLifecycleHook, "/repo/.solir/pre.sh", hashV1, []string{"fs.read", "fs.write"}); err != nil {
		t.Fatalf("expected trusted hook to pass RequireTrusted: %v", err)
	}

	hashV2 := ComputeContentSHA256([]byte("#!/bin/sh\necho tampered\n"))
	evalModified := ledger.Evaluate("hook-pre-commit", TrustKindLifecycleHook, "/repo/.solir/pre.sh", hashV2, []string{"fs.read"})
	if evalModified.Status != TrustStatusModified {
		t.Fatalf("expected modified status on content change, got %s", evalModified.Status)
	}
	if err := ledger.RequireTrusted("hook-pre-commit", TrustKindLifecycleHook, "/repo/.solir/pre.sh", hashV2, []string{"fs.read"}); err == nil {
		t.Fatal("expected modified hook to fail closed")
	}

	if _, err := ledger.SetTrust("a-setup", TrustKindWorkspaceSetup, "/repo/setup.sh", hashV2, true, nil); err != nil {
		t.Fatalf("SetTrust workspace setup: %v", err)
	}

	reopened, err := OpenTrustLedger(home)
	if err != nil {
		t.Fatalf("reopen TrustLedger: %v", err)
	}
	if err := reopened.RequireTrusted("hook-pre-commit", TrustKindLifecycleHook, "/repo/.solir/pre.sh", hashV1, []string{"fs.read"}); err != nil {
		t.Fatalf("expected trusted state to survive reopen: %v", err)
	}
	listed := reopened.List()
	if len(listed) != 2 || listed[0].ID != "a-setup" || listed[1].ID != "hook-pre-commit" {
		t.Fatalf("expected deterministic sorted list, got %+v", listed)
	}
	listed[1].Capabilities[0] = "mutated"
	listedAgain := reopened.List()
	if listedAgain[1].Capabilities[0] != "fs.read" {
		t.Fatalf("List returned aliased Capabilities slice: %+v", listedAgain[1].Capabilities)
	}

	revoked, err := reopened.SetTrust("hook-pre-commit", TrustKindLifecycleHook, "/repo/.solir/pre.sh", hashV1, false, []string{"fs.read"})
	if err != nil {
		t.Fatalf("SetTrust(false): %v", err)
	}
	if revoked.Status != TrustStatusRevoked || revoked.TrustedSHA256 != "" {
		t.Fatalf("expected revoked entry with cleared TrustedSHA256, got %+v", revoked)
	}
	evalRevoked := reopened.Evaluate("hook-pre-commit", TrustKindLifecycleHook, "/repo/.solir/pre.sh", hashV1, []string{"fs.read"})
	if evalRevoked.Status != TrustStatusRevoked {
		t.Fatalf("expected revoked status, got %s", evalRevoked.Status)
	}
	if err := reopened.RequireTrusted("hook-pre-commit", TrustKindLifecycleHook, "/repo/.solir/pre.sh", hashV1, []string{"fs.read"}); err == nil {
		t.Fatal("expected revoked hook to fail closed")
	}
}

func TestTrustLedgerCapabilityGrowthBlocksAutoTrust(t *testing.T) {
	fpA := CanonicalPermissionFingerprint([]string{" FS.Write ", "fs.read", "fs.read", ""})
	fpB := CanonicalPermissionFingerprint([]string{"fs.read", "fs.write"})
	if fpA != fpB || len(fpA) != 64 {
		t.Fatalf("expected canonical fingerprints to match: %q vs %q", fpA, fpB)
	}

	if UpdateGrowsCapabilities([]string{"fs.read", "fs.write"}, []string{" FS.READ "}) {
		t.Fatal("expected capability shrink/same not to count as growth")
	}
	if UpdateGrowsCapabilities([]string{"fs.read"}, []string{"fs.read", "  "}) {
		t.Fatal("expected blank capability not to count as growth")
	}
	if !UpdateGrowsCapabilities([]string{"fs.read"}, []string{"fs.read", "net.egress"}) {
		t.Fatal("expected added capability to count as growth")
	}
	if !UpdateGrowsCapabilities(nil, []string{"shell.exec"}) {
		t.Fatal("expected growth from empty capabilities to be detected")
	}

	ledger, err := OpenTrustLedger(t.TempDir())
	if err != nil {
		t.Fatalf("OpenTrustLedger: %v", err)
	}
	manifestHash := ComputeContentSHA256([]byte(`{"name":"demo-plugin"}`))
	if _, err := ledger.SetTrust("plugin-demo", TrustKindPluginManifest, "/plugins/demo.json", manifestHash, true, []string{"fs.read", "workspace.list"}); err != nil {
		t.Fatalf("SetTrust plugin: %v", err)
	}

	if err := ledger.RequireTrusted("plugin-demo", TrustKindPluginManifest, "/plugins/demo.json", manifestHash, []string{"fs.read"}); err != nil {
		t.Fatalf("expected capability subset to remain trusted: %v", err)
	}
	grown := ledger.Evaluate("plugin-demo", TrustKindPluginManifest, "/plugins/demo.json", manifestHash, []string{"fs.read", "shell.exec"})
	if grown.Status != TrustStatusModified {
		t.Fatalf("expected capability growth to downgrade to modified, got %s", grown.Status)
	}
	if err := ledger.RequireTrusted("plugin-demo", TrustKindPluginManifest, "/plugins/demo.json", manifestHash, []string{"fs.read", "shell.exec"}); err == nil {
		t.Fatal("expected capability growth to fail RequireTrusted")
	}
}

func TestTrustLedgerValidationAndCorruptedFileFailsLoudly(t *testing.T) {
	if _, err := OpenTrustLedger("   "); err == nil {
		t.Fatal("expected empty solirHome to fail")
	}

	home := t.TempDir()
	ledger, err := OpenTrustLedger(home)
	if err != nil {
		t.Fatalf("OpenTrustLedger: %v", err)
	}
	if _, err := ledger.SetTrust("", TrustKindLifecycleHook, "/a", "abc", true, nil); err == nil {
		t.Fatal("expected empty id to fail")
	}
	if _, err := ledger.SetTrust("id-1", TrustEntryKind("invalid"), "/a", "abc", true, nil); err == nil {
		t.Fatal("expected invalid kind to fail")
	}
	if _, err := ledger.SetTrust("id-1", TrustKindLifecycleHook, "/a", "", true, nil); err == nil {
		t.Fatal("expected trusted entry with empty hash to fail")
	}

	hash := ComputeContentSHA256([]byte("ok"))
	if _, err := ledger.SetTrust("id-kind", TrustKindLifecycleHook, "/a", hash, true, nil); err != nil {
		t.Fatalf("SetTrust: %v", err)
	}
	mismatch := ledger.Evaluate("id-kind", TrustKindPluginManifest, "/a", hash, nil)
	if mismatch.Status != TrustStatusModified {
		t.Fatalf("expected kind mismatch to fail closed as modified, got %s", mismatch.Status)
	}

	corruptPath := filepath.Join(home, "meta", "trust_ledger.json")
	if err := os.WriteFile(corruptPath, []byte("{not-json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenTrustLedger(home); err == nil {
		t.Fatal("expected corrupted trust_ledger.json to fail loudly")
	}
}

func TestTrustLedgerConcurrentAccess(t *testing.T) {
	ledger, err := OpenTrustLedger(t.TempDir())
	if err != nil {
		t.Fatalf("OpenTrustLedger: %v", err)
	}
	hash := ComputeContentSHA256([]byte("concurrent-hook"))
	if _, err := ledger.SetTrust("shared-hook", TrustKindLifecycleHook, "/repo/hook.sh", hash, true, []string{"fs.read"}); err != nil {
		t.Fatalf("SetTrust: %v", err)
	}

	var wg sync.WaitGroup
	for range 12 {
		wg.Go(func() {
			if err := ledger.RequireTrusted("shared-hook", TrustKindLifecycleHook, "/repo/hook.sh", hash, []string{"fs.read"}); err != nil {
				t.Errorf("RequireTrusted failed: %v", err)
			}
			_ = ledger.List()
		})
	}
	wg.Wait()
}
