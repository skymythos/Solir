package tools

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func writeFakeToolBinary(t *testing.T, path, versionLine string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatalf("mkdir %s: %v", path, err)
	}
	script := "#!/bin/sh\necho " + versionLine + "\n"
	if err := os.WriteFile(path, []byte(script), 0o700); err != nil {
		t.Fatalf("write binary %s: %v", path, err)
	}
}

func findToolEntry(t *testing.T, list ListResult, id string) ToolEntry {
	t.Helper()
	for _, entry := range list.Tools {
		if entry.ID == id {
			return entry
		}
	}
	t.Fatalf("tool %q not found in list", id)
	return ToolEntry{}
}

func TestFiveTierPriorityAndManualSwitchForAntigravity(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	appsDir := filepath.Join(t.TempDir(), "Applications")
	t.Setenv("PATH", t.TempDir())

	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	mgr, err := OpenManager(solirHome, userHome, policy)
	if err != nil {
		t.Fatal(err)
	}
	mgr.systemAppsDir = appsDir

	agyAppPlist := filepath.Join(appsDir, "Antigravity.app", "Contents", "Info.plist")
	if err := os.MkdirAll(filepath.Dir(agyAppPlist), 0o700); err != nil {
		t.Fatal(err)
	}
	plistXML := `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>2.40.0</string></dict></plist>`
	if err := os.WriteFile(agyAppPlist, []byte(plistXML), 0o600); err != nil {
		t.Fatal(err)
	}
	agentAPI := filepath.Join(userHome, ".gemini", "antigravity", "bin", "agentapi")
	writeFakeToolBinary(t, agentAPI, "agentapi")

	if before := findToolEntry(t, mgr.List(), "agy"); before.Source != SourceNone || before.Installed {
		t.Fatalf("expected zero silent scan before DiscoveryAccess, got %+v", before)
	}

	if _, err := policy.SetDiscovery(true, true); err != nil {
		t.Fatal(err)
	}

	bridgeOnly := findToolEntry(t, mgr.List(), "agy")
	if bridgeOnly.Installed || bridgeOnly.Source != SourceDesktopBridge || bridgeOnly.Version != "2.40.0" {
		t.Fatalf("expected desktop_bridge v2.40.0 when only Antigravity.app present, got %+v", bridgeOnly)
	}
	if bridgeOnly.RuntimeOrigin != "Antigravity Desktop (agentapi)" || len(bridgeOnly.Candidates) != 1 || bridgeOnly.Candidates[0].Runnable {
		t.Fatalf("unexpected desktop_bridge metadata: %+v", bridgeOnly)
	}

	geminiAgy := filepath.Join(appsDir, "Gemini.app", "Contents", "Helpers", "agy")
	writeFakeToolBinary(t, geminiAgy, "1.5.5")
	desktopWin := findToolEntry(t, mgr.List(), "agy")
	if !desktopWin.Installed || desktopWin.Source != SourceDesktopApp || desktopWin.BinaryPath != geminiAgy || desktopWin.Version != "1.5.5" {
		t.Fatalf("expected Gemini Desktop v1.5.5 to beat desktop_bridge, got %+v", desktopWin)
	}
	if desktopWin.RuntimeOrigin != "Gemini Desktop" || len(desktopWin.Candidates) != 2 {
		t.Fatalf("expected 2 candidates with Gemini Desktop active, got %+v", desktopWin)
	}

	standaloneAgy := filepath.Join(userHome, ".local", "bin", "agy")
	writeFakeToolBinary(t, standaloneAgy, "1.5.30")
	cliWin := findToolEntry(t, mgr.List(), "agy")
	if !cliWin.Installed || cliWin.Source != SourceHost || cliWin.BinaryPath != standaloneAgy || cliWin.Version != "1.5.30" {
		t.Fatalf("expected Standalone CLI v1.5.30 to beat Gemini Desktop, got %+v", cliWin)
	}
	if cliWin.RuntimeOrigin != "Standalone CLI" || len(cliWin.Candidates) != 3 {
		t.Fatalf("expected 3 candidates, got %+v", cliWin)
	}

	layout, err := policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	sandboxAgy := filepath.Join(layout.BinDir(), "agy")
	writeFakeToolBinary(t, sandboxAgy, "1.5.35")
	sbWin := findToolEntry(t, mgr.List(), "agy")
	if sbWin.Source != SourceSandbox || sbWin.BinaryPath != sandboxAgy || sbWin.RuntimeOrigin != "Solir Sandbox" {
		t.Fatalf("expected Solir Sandbox to beat Standalone CLI, got %+v", sbWin)
	}

	if err := mgr.SetCustomPath("agy", geminiAgy); err != nil {
		t.Fatal(err)
	}
	customWin := findToolEntry(t, mgr.List(), "agy")
	if customWin.Source != SourceCustomPath || customWin.BinaryPath != geminiAgy || customWin.Version != "1.5.5" || customWin.RuntimeOrigin != "Gemini Desktop" {
		t.Fatalf("expected manual switch to Gemini Desktop via CustomPath preserving origin, got %+v", customWin)
	}
	if len(customWin.Candidates) < 3 {
		t.Fatalf("expected full candidate list retained during override, got %+v", customWin.Candidates)
	}
}

func TestDesktopAppDiscoveryAndSemverTieBreakForCodexAndClaude(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	appsDir := filepath.Join(t.TempDir(), "Applications")
	t.Setenv("PATH", t.TempDir())

	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := policy.SetDiscovery(true, true); err != nil {
		t.Fatal(err)
	}
	mgr, err := OpenManager(solirHome, userHome, policy)
	if err != nil {
		t.Fatal(err)
	}
	mgr.systemAppsDir = appsDir

	chatgptCodex := filepath.Join(appsDir, "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin", "codex")
	codexDesktop := filepath.Join(appsDir, "Codex.app", "Contents", "Resources", "codex")
	writeFakeToolBinary(t, chatgptCodex, "codex-cli 0.177.1")
	writeFakeToolBinary(t, codexDesktop, "codex-cli 0.180.0")

	claudeOld := filepath.Join(userHome, "Library", "Application Support", "Claude", "claude-code", "2.0.10", "claude")
	claudeNew := filepath.Join(userHome, "Library", "Application Support", "Claude", "claude-code", "2.1.45", "claude")
	writeFakeToolBinary(t, claudeOld, "2.0.10")
	writeFakeToolBinary(t, claudeNew, "2.1.45")

	res := mgr.List()
	codexEntry := findToolEntry(t, res, "codex")
	if !codexEntry.Installed || codexEntry.Source != SourceDesktopApp || codexEntry.BinaryPath != codexDesktop || codexEntry.Version != "0.180.0" {
		t.Fatalf("expected newer Codex Desktop v0.180.0 over ChatGPT Desktop v0.177.1, got %+v", codexEntry)
	}
	if len(codexEntry.Candidates) != 2 {
		t.Fatalf("expected both Codex Desktop and ChatGPT Desktop candidates, got %+v", codexEntry.Candidates)
	}

	claudeEntry := findToolEntry(t, res, "claude")
	if !claudeEntry.Installed || claudeEntry.Source != SourceDesktopApp || claudeEntry.BinaryPath != claudeNew || claudeEntry.Version != "2.1.45" {
		t.Fatalf("expected newest Claude Desktop v2.1.45, got %+v", claudeEntry)
	}
	if claudeEntry.RuntimeOrigin != "Claude Desktop" {
		t.Fatalf("expected Claude Desktop origin, got %+v", claudeEntry)
	}
}
