package tools

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func mustHostDiscoveryGrant(t *testing.T, allowPathScan, allowAuthCheck bool) sandbox.DiscoveryGrant {
	t.Helper()
	policy, err := sandbox.OpenPolicyStore(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := policy.SetDiscovery(allowPathScan, allowAuthCheck); err != nil {
		t.Fatal(err)
	}
	grant, _ := policy.DiscoveryGrant()
	return grant
}

func makeFakeAppBundle(t *testing.T, dir, bundleName string) string {
	t.Helper()
	full := filepath.Join(dir, bundleName)
	if err := os.MkdirAll(full, 0o700); err != nil {
		t.Fatalf("mkdir %s: %v", full, err)
	}
	return full
}

func TestDetectHostAppsFailsClosedWithoutPathScanGrant(t *testing.T) {
	appsDir := filepath.Join(t.TempDir(), "Applications")
	makeFakeAppBundle(t, appsDir, "Cursor.app")
	t.Setenv("PATH", t.TempDir())

	var zeroGrant sandbox.DiscoveryGrant
	apps, granted := DetectHostApps(zeroGrant, []string{appsDir})
	if granted || len(apps) != 0 {
		t.Fatalf("expected empty result with zero grant, got granted=%v apps=%+v", granted, apps)
	}

	authOnly := mustHostDiscoveryGrant(t, false, true)
	apps, granted = DetectHostApps(authOnly, []string{appsDir})
	if granted || len(apps) != 0 {
		t.Fatalf("expected empty result with auth-only grant, got granted=%v apps=%+v", granted, apps)
	}
}

func TestDetectHostAppsDiscoversBundlesPathAndCategories(t *testing.T) {
	sysApps := filepath.Join(t.TempDir(), "SystemApps")
	userApps := filepath.Join(t.TempDir(), "UserApps")
	binDir := filepath.Join(t.TempDir(), "bin")
	t.Setenv("PATH", binDir)

	cursorBundle := makeFakeAppBundle(t, sysApps, "Cursor.app")
	vscodeBundle := makeFakeAppBundle(t, sysApps, "Visual Studio Code.app")
	windsurfBundle := makeFakeAppBundle(t, userApps, "Windsurf.app")
	antigravityBundle := makeFakeAppBundle(t, userApps, "Antigravity.app")
	xcodeBundle := makeFakeAppBundle(t, sysApps, "Xcode.app")
	ghosttyBundle := makeFakeAppBundle(t, sysApps, "Ghostty.app")
	itermBundle := makeFakeAppBundle(t, userApps, "iTerm.app")
	warpBundle := makeFakeAppBundle(t, sysApps, "Warp.app")
	terminalBundle := makeFakeAppBundle(t, sysApps, "Terminal.app")

	zedBin := filepath.Join(binDir, "zed")
	writeFakeToolBinary(t, zedBin, "zed 0.1")

	grant := mustHostDiscoveryGrant(t, true, false)
	apps, granted := DetectHostApps(grant, []string{sysApps, userApps})
	if !granted {
		t.Fatal("expected discovery_granted=true with AllowPathScan grant")
	}

	byID := make(map[string]HostAppEntry, len(apps))
	for _, entry := range apps {
		byID[entry.ID] = entry
	}

	expected := []HostAppEntry{
		{ID: "cursor", Name: "Cursor", Category: "editor", AppPath: cursorBundle, Installed: true},
		{ID: "vscode", Name: "VS Code", Category: "editor", AppPath: vscodeBundle, Installed: true},
		{ID: "zed", Name: "Zed", Category: "editor", AppPath: zedBin, Installed: true},
		{ID: "windsurf", Name: "Windsurf", Category: "editor", AppPath: windsurfBundle, Installed: true},
		{ID: "antigravity", Name: "Antigravity", Category: "editor", AppPath: antigravityBundle, Installed: true},
		{ID: "xcode", Name: "Xcode", Category: "editor", AppPath: xcodeBundle, Installed: true},
		{ID: "ghostty", Name: "Ghostty", Category: "terminal", AppPath: ghosttyBundle, Installed: true},
		{ID: "iterm2", Name: "iTerm2", Category: "terminal", AppPath: itermBundle, Installed: true},
		{ID: "warp", Name: "Warp", Category: "terminal", AppPath: warpBundle, Installed: true},
		{ID: "terminal", Name: "Terminal", Category: "terminal", AppPath: terminalBundle, Installed: true},
	}
	for _, want := range expected {
		got, ok := byID[want.ID]
		if !ok {
			t.Fatalf("expected app %q to be detected, got map=%+v", want.ID, byID)
		}
		if got != want {
			t.Fatalf("mismatch for %q: got %+v, want %+v", want.ID, got, want)
		}
	}

	finder, hasFinder := byID["finder"]
	if runtime.GOOS == "darwin" {
		if !hasFinder || !finder.Installed || finder.Category != "files" {
			t.Fatalf("expected finder always available on darwin, got ok=%v entry=%+v", hasFinder, finder)
		}
	}
}

func TestDetectHostAppsPrefersAppBundleOverPathCLI(t *testing.T) {
	appsDir := filepath.Join(t.TempDir(), "Applications")
	binDir := filepath.Join(t.TempDir(), "bin")
	t.Setenv("PATH", binDir)

	cursorBundle := makeFakeAppBundle(t, appsDir, "Cursor.app")
	writeFakeToolBinary(t, filepath.Join(binDir, "cursor"), "cursor 1.0")

	grant := mustHostDiscoveryGrant(t, true, false)
	apps, granted := DetectHostApps(grant, []string{appsDir})
	if !granted {
		t.Fatal("expected granted=true")
	}
	found := false
	for _, entry := range apps {
		if entry.ID == "cursor" {
			found = true
			if entry.AppPath != cursorBundle {
				t.Fatalf("expected app bundle %q to win over PATH binary, got %q", cursorBundle, entry.AppPath)
			}
		}
	}
	if !found {
		t.Fatal("expected cursor to be detected")
	}
}
