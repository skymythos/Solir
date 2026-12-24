package tools

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func newTestUpdateClient() (*http.Client, func()) {
	tr := &http.Transport{DisableKeepAlives: true}
	return &http.Client{
		Transport: tr,
		Timeout:   5 * time.Second,
	}, tr.CloseIdleConnections
}

func TestDefaultRegistrySpecsIncludeUpdateSources(t *testing.T) {
	specs := DefaultRegistrySpecs()
	want := map[string]struct {
		kind string
		pkg  string
	}{
		"claude":   {kind: UpdateSourceKindNPM, pkg: "@anthropic-ai/claude-code"},
		"codex":    {kind: UpdateSourceKindNPM, pkg: "@openai/codex"},
		"agy":      {kind: UpdateSourceKindURL, pkg: "https://antigravity.google/cli"},
		"gemini":   {kind: UpdateSourceKindNPM, pkg: "@google/gemini-cli"},
		"opencode": {kind: UpdateSourceKindNPM, pkg: "opencode-ai"},
		"pi":       {kind: UpdateSourceKindNPM, pkg: "@mariozechner/pi-coding-agent"},
		"qwen":     {kind: UpdateSourceKindNPM, pkg: "@qwen-code/qwen-code"},
		"grok":     {kind: UpdateSourceKindURL, pkg: "https://x.ai/cli"},
		"dsh":      {kind: UpdateSourceKindNPM, pkg: "@deepseek-ai/dsh"},
	}
	if len(specs) != len(want) {
		t.Fatalf("expected %d default specs, got %d", len(want), len(specs))
	}
	for _, sp := range specs {
		exp, ok := want[sp.ID]
		if !ok {
			t.Fatalf("unexpected spec id %q", sp.ID)
		}
		if sp.UpdateSource.Kind != exp.kind || sp.UpdateSource.PackageOrRepo != exp.pkg {
			t.Fatalf("tool %s update source = %+v, want kind=%q pkg=%q", sp.ID, sp.UpdateSource, exp.kind, exp.pkg)
		}
		if strings.TrimSpace(sp.UpdateSource.ReleaseNotesURL) == "" {
			t.Fatalf("tool %s missing release notes url", sp.ID)
		}
	}
}

func TestDetectUpgradeChannelCoversAllSourcesAndPaths(t *testing.T) {
	tmp := t.TempDir()
	cellarBin := filepath.Join(tmp, "homebrew", "Cellar", "opencode", "1.0.0", "bin", "opencode")
	writeFakeToolBinary(t, cellarBin, "1.0.0")
	brewBinDir := filepath.Join(tmp, "homebrew", "bin")
	if err := os.MkdirAll(brewBinDir, 0o700); err != nil {
		t.Fatal(err)
	}
	cellarLink := filepath.Join(brewBinDir, "opencode")
	if err := os.Symlink(cellarBin, cellarLink); err != nil {
		t.Fatal(err)
	}

	caskBin := filepath.Join(tmp, "homebrew", "Caskroom", "codex", "0.170.0", "codex")
	writeFakeToolBinary(t, caskBin, "0.170.0")
	caskLink := filepath.Join(brewBinDir, "codex")
	if err := os.Symlink(caskBin, caskLink); err != nil {
		t.Fatal(err)
	}

	npmReal := filepath.Join(tmp, "lib", "node_modules", "@openai", "codex", "bin", "codex")
	writeFakeToolBinary(t, npmReal, "0.170.0")
	npmLink := filepath.Join(tmp, "bin", "codex")
	if err := os.MkdirAll(filepath.Dir(npmLink), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(npmReal, npmLink); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name     string
		entry    ToolEntry
		wantMeth string
		wantCmd  []string
		wantRun  bool
	}{
		{
			name:     "sandbox",
			entry:    ToolEntry{ID: "claude", Installed: true, Source: SourceSandbox, BinaryPath: "/sandbox/bin/claude"},
			wantMeth: UpgradeMethodSandbox,
			wantRun:  true,
		},
		{
			name:     "homebrew_cellar_symlink",
			entry:    ToolEntry{ID: "opencode", Installed: true, Source: SourceHost, BinaryPath: cellarLink},
			wantMeth: UpgradeMethodHomebrew,
			wantCmd:  []string{"brew", "upgrade", "opencode"},
			wantRun:  true,
		},
		{
			name:     "homebrew_caskroom_symlink",
			entry:    ToolEntry{ID: "codex", Installed: true, Source: SourceHost, BinaryPath: caskLink},
			wantMeth: UpgradeMethodHomebrew,
			wantCmd:  []string{"brew", "upgrade", "--cask", "codex"},
			wantRun:  true,
		},
		{
			name:     "desktop_app_source",
			entry:    ToolEntry{ID: "codex", Installed: true, Source: SourceDesktopApp, BinaryPath: "/Applications/Codex.app/Contents/Resources/codex"},
			wantMeth: UpgradeMethodDesktopApp,
			wantRun:  false,
		},
		{
			name:     "custom_path_into_app_bundle",
			entry:    ToolEntry{ID: "agy", Installed: true, Source: SourceCustomPath, BinaryPath: "/Applications/Gemini.app/Contents/Helpers/agy"},
			wantMeth: UpgradeMethodDesktopApp,
			wantRun:  false,
		},
		{
			name:     "claude_desktop_support_bundle",
			entry:    ToolEntry{ID: "claude", Installed: true, Source: SourceCustomPath, BinaryPath: "/Users/alice/Library/Application Support/Claude/claude-code/2.1.0/claude"},
			wantMeth: UpgradeMethodDesktopApp,
			wantRun:  false,
		},
		{
			name:     "desktop_bridge_agy",
			entry:    ToolEntry{ID: "agy", Installed: false, Source: SourceDesktopBridge, BinaryPath: "/Applications/Antigravity.app"},
			wantMeth: UpgradeMethodSandboxInstall,
			wantRun:  true,
		},
		{
			name:     "npm_global_symlink",
			entry:    ToolEntry{ID: "codex", Installed: true, Source: SourceHost, BinaryPath: npmLink},
			wantMeth: UpgradeMethodNPM,
			wantCmd:  []string{"npm", "install", "-g", "@openai/codex@latest"},
			wantRun:  true,
		},
		{
			name:     "self_update_claude",
			entry:    ToolEntry{ID: "claude", Installed: true, Source: SourceHost, BinaryPath: "/Users/alice/.local/bin/claude"},
			wantMeth: UpgradeMethodSelfUpdate,
			wantCmd:  []string{"/Users/alice/.local/bin/claude", "update"},
			wantRun:  true,
		},
		{
			name:     "self_update_codex",
			entry:    ToolEntry{ID: "codex", Installed: true, Source: SourceHost, BinaryPath: "/Users/alice/.local/bin/codex"},
			wantMeth: UpgradeMethodSelfUpdate,
			wantCmd:  []string{"/Users/alice/.local/bin/codex", "update"},
			wantRun:  true,
		},
		{
			name:     "npm_fallback_gemini",
			entry:    ToolEntry{ID: "gemini", Installed: true, Source: SourceHost, BinaryPath: "/usr/local/bin/gemini"},
			wantMeth: UpgradeMethodNPM,
			wantCmd:  []string{"npm", "install", "-g", "@google/gemini-cli@latest"},
			wantRun:  true,
		},
		{
			name:     "not_installed",
			entry:    ToolEntry{ID: "pi", Installed: false, Source: SourceNone},
			wantMeth: "",
			wantRun:  false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotMethod, gotCmd, gotRun := DetectUpgradeChannel(tc.entry)
			if gotMethod != tc.wantMeth || gotRun != tc.wantRun || !slices.Equal(gotCmd, tc.wantCmd) {
				t.Fatalf("DetectUpgradeChannel(%+v) = (%q, %v, %v), want (%q, %v, %v)",
					tc.entry, gotMethod, gotCmd, gotRun, tc.wantMeth, tc.wantCmd, tc.wantRun)
			}
		})
	}
}

func TestCheckUpdatesTTLCacheForceRefreshAndListPropagation(t *testing.T) {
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

	claudeBin := filepath.Join(userHome, ".local", "bin", "claude")
	codexBin := filepath.Join(appsDir, "Codex.app", "Contents", "Resources", "codex")
	geminiBin := filepath.Join(userHome, ".npm-global", "bin", "gemini")
	writeFakeToolBinary(t, claudeBin, "1.0.0")
	writeFakeToolBinary(t, codexBin, "codex-cli 0.175.0")
	writeFakeToolBinary(t, geminiBin, "2.0.0")
	if err := mgr.SetCustomPath("claude", claudeBin); err != nil {
		t.Fatal(err)
	}
	if err := mgr.SetCustomPath("codex", codexBin); err != nil {
		t.Fatal(err)
	}
	if err := mgr.SetCustomPath("gemini", geminiBin); err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	hits := make(map[string]int)
	versions := map[string]string{
		"/@anthropic-ai/claude-code/latest":     "1.2.3",
		"/@openai/codex/latest":                 "0.180.0",
		"/@google/gemini-cli/latest":            "2.0.0",
		"/opencode-ai/latest":                   "0.9.1",
		"/@mariozechner/pi-coding-agent/latest": "0.5.0",
		"/@qwen-code/qwen-code/latest":          "0.4.2",
		"/@deepseek-ai/dsh/latest":              "0.3.0",
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		hits[r.URL.Path]++
		ver, ok := versions[r.URL.Path]
		mu.Unlock()
		if !ok {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(map[string]string{"version": ver}); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
		}
	}))
	t.Cleanup(srv.Close)

	client, closeIdle := newTestUpdateClient()
	t.Cleanup(closeIdle)
	mgr.HTTPClient = client
	mgr.RegistryBaseURL = srv.URL

	currentNow := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	mgr.nowFunc = func() time.Time { return currentNow }

	entries, err := mgr.CheckUpdates(context.Background(), []string{"claude", "codex", "agy"}, false)
	if err != nil {
		t.Fatalf("CheckUpdates failed: %v", err)
	}
	byID := indexToolEntries(entries)
	claude := byID["claude"]
	if claude.LatestVersion != "1.2.3" || !claude.UpdateAvailable || claude.CheckedAtUnix != currentNow.Unix() || claude.UpgradeMethod != UpgradeMethodSelfUpdate {
		t.Fatalf("unexpected claude entry: %+v", claude)
	}
	codex := byID["codex"]
	if codex.LatestVersion != "0.180.0" || !codex.UpdateAvailable || codex.UpgradeMethod != UpgradeMethodDesktopApp || codex.ReleaseNotesURL == "" {
		t.Fatalf("unexpected codex entry: %+v", codex)
	}
	agy := byID["agy"]
	if agy.ReleaseNotesURL != "https://antigravity.google/cli" || agy.UpdateAvailable || agy.CheckedAtUnix != currentNow.Unix() {
		t.Fatalf("unexpected agy entry: %+v", agy)
	}

	mu.Lock()
	claudeHits := hits["/@anthropic-ai/claude-code/latest"]
	codexHits := hits["/@openai/codex/latest"]
	geminiHits := hits["/@google/gemini-cli/latest"]
	mu.Unlock()
	if claudeHits != 1 || codexHits != 1 || geminiHits != 0 {
		t.Fatalf("unexpected initial hit counts claude=%d codex=%d gemini=%d", claudeHits, codexHits, geminiHits)
	}

	currentNow = currentNow.Add(5 * time.Minute)
	if _, err := mgr.CheckUpdates(context.Background(), []string{"claude", "codex"}, false); err != nil {
		t.Fatalf("cached CheckUpdates failed: %v", err)
	}
	mu.Lock()
	if hits["/@anthropic-ai/claude-code/latest"] != 1 || hits["/@openai/codex/latest"] != 1 {
		t.Fatalf("expected TTL cache hit without network calls, got %+v", hits)
	}
	mu.Unlock()

	if _, err := mgr.CheckUpdates(context.Background(), []string{"claude"}, true); err != nil {
		t.Fatalf("forceRefresh CheckUpdates failed: %v", err)
	}
	mu.Lock()
	if hits["/@anthropic-ai/claude-code/latest"] != 2 || hits["/@openai/codex/latest"] != 1 {
		t.Fatalf("expected forceRefresh to re-query only claude, got %+v", hits)
	}
	mu.Unlock()

	currentNow = currentNow.Add(16 * time.Minute)
	if _, err := mgr.CheckUpdates(context.Background(), []string{"codex"}, false); err != nil {
		t.Fatalf("post-TTL CheckUpdates failed: %v", err)
	}
	mu.Lock()
	if hits["/@openai/codex/latest"] != 2 {
		t.Fatalf("expected TTL expiry to re-query codex, got %+v", hits)
	}
	mu.Unlock()

	listed := indexToolEntries(mgr.List().Tools)
	if listed["claude"].LatestVersion != "1.2.3" || !listed["claude"].UpdateAvailable || listed["claude"].UpgradeMethod != UpgradeMethodSelfUpdate {
		t.Fatalf("expected List() to include cached claude update metadata, got %+v", listed["claude"])
	}
	if listed["gemini"].UpgradeMethod != UpgradeMethodNPM {
		t.Fatalf("expected List() to include gemini UpgradeMethod=npm, got %+v", listed["gemini"])
	}

	if _, err := mgr.CheckUpdates(context.Background(), []string{"does-not-exist"}, true); err == nil {
		t.Fatal("expected unknown tool ID to return error")
	}
}

func TestCheckUpdatesGitHubReleaseAndErrorHandling(t *testing.T) {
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

	var failMode atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if failMode.Load() {
			http.Error(w, "upstream down", http.StatusBadGateway)
			return
		}
		if r.URL.Path != "/repos/example/custom-cli/releases/latest" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(map[string]string{
			"tag_name": "v3.4.5",
			"html_url": "https://github.com/example/custom-cli/releases/tag/v3.4.5",
		}); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
		}
	}))
	t.Cleanup(srv.Close)

	client, closeIdle := newTestUpdateClient()
	t.Cleanup(closeIdle)
	mgr.HTTPClient = client
	mgr.GitHubAPIBaseURL = srv.URL

	customBin := filepath.Join(t.TempDir(), "grok")
	writeFakeToolBinary(t, customBin, "3.1.0")
	if err := mgr.SetCustomPath("grok", customBin); err != nil {
		t.Fatal(err)
	}
	for i := range mgr.specs {
		if mgr.specs[i].ID == "grok" {
			mgr.specs[i].UpdateSource = UpdateSource{
				Kind:            UpdateSourceKindGitHubRelease,
				PackageOrRepo:   "example/custom-cli",
				ReleaseNotesURL: "https://github.com/example/custom-cli/releases",
			}
		}
	}

	entries, err := mgr.CheckUpdates(context.Background(), []string{"grok"}, true)
	if err != nil {
		t.Fatalf("CheckUpdates github_release failed: %v", err)
	}
	grok := indexToolEntries(entries)["grok"]
	if grok.LatestVersion != "3.4.5" || !grok.UpdateAvailable || grok.ReleaseNotesURL != "https://github.com/example/custom-cli/releases/tag/v3.4.5" {
		t.Fatalf("unexpected github_release result: %+v", grok)
	}

	failMode.Store(true)
	if _, err := mgr.CheckUpdates(context.Background(), []string{"grok"}, true); err == nil {
		t.Fatal("expected single-tool upstream 502 to return error")
	}
}

func TestUpgradeDesktopAppRefusesMutationAndSurfacesReleaseNotes(t *testing.T) {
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

	codexBundleBin := filepath.Join(appsDir, "Codex.app", "Contents", "Resources", "codex")
	writeFakeToolBinary(t, codexBundleBin, "codex-cli 0.175.0")
	if err := mgr.SetCustomPath("codex", codexBundleBin); err != nil {
		t.Fatal(err)
	}
	beforeBytes, err := os.ReadFile(codexBundleBin)
	if err != nil {
		t.Fatal(err)
	}
	beforeInfo, err := os.Stat(codexBundleBin)
	if err != nil {
		t.Fatal(err)
	}

	var logs []string
	entry, err := mgr.Upgrade(context.Background(), "codex", func(line string) {
		logs = append(logs, line)
	})
	if !errors.Is(err, ErrDesktopAppUpgradeUnsupported) {
		t.Fatalf("expected ErrDesktopAppUpgradeUnsupported, got %v", err)
	}
	var deskErr *DesktopAppUpgradeError
	if !errors.As(err, &deskErr) {
		t.Fatalf("expected *DesktopAppUpgradeError, got %T", err)
	}
	if deskErr.ReleaseNotesURL == "" || !strings.Contains(deskErr.Error(), "Desktop") {
		t.Fatalf("expected release notes url in error, got %+v", deskErr)
	}
	if entry.UpgradeMethod != UpgradeMethodDesktopApp || len(logs) != 0 {
		t.Fatalf("expected desktop_app entry and 0 logs, got entry=%+v logs=%v", entry, logs)
	}
	afterBytes, err := os.ReadFile(codexBundleBin)
	if err != nil {
		t.Fatal(err)
	}
	afterInfo, err := os.Stat(codexBundleBin)
	if err != nil {
		t.Fatal(err)
	}
	if string(afterBytes) != string(beforeBytes) || !afterInfo.ModTime().Equal(beforeInfo.ModTime()) {
		t.Fatal("signed .app bundle binary was unexpectedly mutated")
	}
}

func TestUpgradeSelfUpdateHomebrewNPMAndSandboxChannels(t *testing.T) {
	t.Run("self_update", func(t *testing.T) {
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

		verFile := filepath.Join(t.TempDir(), "claude.ver")
		if err := os.WriteFile(verFile, []byte("1.0.0\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		claudeBin := filepath.Join(userHome, ".local", "bin", "claude")
		if err := os.MkdirAll(filepath.Dir(claudeBin), 0o700); err != nil {
			t.Fatal(err)
		}
		script := "#!/bin/sh\nif [ \"$1\" = \"update\" ]; then\n  echo \"updating claude\"\n  echo \"1.2.3\" > \"" + verFile + "\"\n  echo \"done\"\n  exit 0\nfi\nIFS= read -r v < \"" + verFile + "\"\necho \"$v\"\n"
		if err := os.WriteFile(claudeBin, []byte(script), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := mgr.SetCustomPath("claude", claudeBin); err != nil {
			t.Fatal(err)
		}

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			if err := json.NewEncoder(w).Encode(map[string]string{"version": "1.2.3"}); err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
			}
		}))
		t.Cleanup(srv.Close)
		client, closeIdle := newTestUpdateClient()
		t.Cleanup(closeIdle)
		mgr.HTTPClient = client
		mgr.RegistryBaseURL = srv.URL

		checked, err := mgr.CheckUpdates(context.Background(), []string{"claude"}, true)
		if err != nil {
			t.Fatal(err)
		}
		if !indexToolEntries(checked)["claude"].UpdateAvailable {
			t.Fatal("expected claude UpdateAvailable=true before upgrade")
		}

		var logs []string
		updated, err := mgr.Upgrade(context.Background(), "claude", func(line string) {
			logs = append(logs, line)
		})
		if err != nil {
			t.Fatalf("Upgrade self_update failed: %v", err)
		}
		if updated.Version != "1.2.3" || updated.UpdateAvailable {
			t.Fatalf("expected version 1.2.3 and UpdateAvailable=false after self_update, got %+v", updated)
		}
		if !slices.Contains(logs, "updating claude") || !slices.Contains(logs, "done") {
			t.Fatalf("expected streamed self_update logs, got %v", logs)
		}
	})

	t.Run("homebrew_formula_and_cask", func(t *testing.T) {
		solirHome := t.TempDir()
		userHome := t.TempDir()
		fakeBinDir := t.TempDir()
		t.Setenv("PATH", fakeBinDir)

		policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
		if err != nil {
			t.Fatal(err)
		}
		mgr, err := OpenManager(solirHome, userHome, policy)
		if err != nil {
			t.Fatal(err)
		}

		opencodeVerFile := filepath.Join(t.TempDir(), "opencode.ver")
		if err := os.WriteFile(opencodeVerFile, []byte("1.0.0\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		cellarBin := filepath.Join(t.TempDir(), "Cellar", "opencode", "1.0.0", "bin", "opencode")
		if err := os.MkdirAll(filepath.Dir(cellarBin), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(cellarBin, []byte("#!/bin/sh\nIFS= read -r v < \""+opencodeVerFile+"\"\necho \"$v\"\n"), 0o700); err != nil {
			t.Fatal(err)
		}
		opencodeLink := filepath.Join(fakeBinDir, "opencode")
		if err := os.Symlink(cellarBin, opencodeLink); err != nil {
			t.Fatal(err)
		}
		if err := mgr.SetCustomPath("opencode", opencodeLink); err != nil {
			t.Fatal(err)
		}

		codexVerFile := filepath.Join(t.TempDir(), "codex.ver")
		if err := os.WriteFile(codexVerFile, []byte("0.170.0\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		caskBin := filepath.Join(t.TempDir(), "Caskroom", "codex", "0.170.0", "codex")
		if err := os.MkdirAll(filepath.Dir(caskBin), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(caskBin, []byte("#!/bin/sh\nIFS= read -r v < \""+codexVerFile+"\"\necho \"$v\"\n"), 0o700); err != nil {
			t.Fatal(err)
		}
		codexLink := filepath.Join(fakeBinDir, "codex")
		if err := os.Symlink(caskBin, codexLink); err != nil {
			t.Fatal(err)
		}
		if err := mgr.SetCustomPath("codex", codexLink); err != nil {
			t.Fatal(err)
		}

		brewArgsFile := filepath.Join(t.TempDir(), "brew.args")
		brewBin := filepath.Join(fakeBinDir, "brew")
		brewScript := "#!/bin/sh\necho \"$*\" >> \"" + brewArgsFile + "\"\necho \"brew running: $*\"\nif [ \"$2\" = \"opencode\" ]; then\n  echo \"1.5.0\" > \"" + opencodeVerFile + "\"\nfi\nif [ \"$2\" = \"--cask\" ] && [ \"$3\" = \"codex\" ]; then\n  echo \"0.180.0\" > \"" + codexVerFile + "\"\nfi\n"
		if err := os.WriteFile(brewBin, []byte(brewScript), 0o700); err != nil {
			t.Fatal(err)
		}

		var logs []string
		updatedOpen, err := mgr.Upgrade(context.Background(), "opencode", func(line string) {
			logs = append(logs, line)
		})
		if err != nil {
			t.Fatalf("Upgrade homebrew formula failed: %v", err)
		}
		if updatedOpen.Version != "1.5.0" || updatedOpen.UpgradeMethod != UpgradeMethodHomebrew {
			t.Fatalf("expected opencode 1.5.0 via homebrew, got %+v", updatedOpen)
		}

		updatedCodex, err := mgr.Upgrade(context.Background(), "codex", func(line string) {
			logs = append(logs, line)
		})
		if err != nil {
			t.Fatalf("Upgrade homebrew cask failed: %v", err)
		}
		if updatedCodex.Version != "0.180.0" || updatedCodex.UpgradeMethod != UpgradeMethodHomebrew {
			t.Fatalf("expected codex 0.180.0 via homebrew, got %+v", updatedCodex)
		}

		rawArgs, err := os.ReadFile(brewArgsFile)
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(strings.TrimSpace(string(rawArgs)), "\n")
		wantLines := []string{"upgrade opencode", "upgrade --cask codex"}
		if !slices.Equal(lines, wantLines) {
			t.Fatalf("brew args = %v, want %v", lines, wantLines)
		}
	})

	t.Run("npm_global", func(t *testing.T) {
		solirHome := t.TempDir()
		userHome := t.TempDir()
		fakeBinDir := t.TempDir()
		t.Setenv("PATH", fakeBinDir)

		policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
		if err != nil {
			t.Fatal(err)
		}
		mgr, err := OpenManager(solirHome, userHome, policy)
		if err != nil {
			t.Fatal(err)
		}

		verFile := filepath.Join(t.TempDir(), "gemini.ver")
		if err := os.WriteFile(verFile, []byte("2.0.0\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		geminiBin := filepath.Join(userHome, ".npm-global", "bin", "gemini")
		if err := os.MkdirAll(filepath.Dir(geminiBin), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(geminiBin, []byte("#!/bin/sh\nIFS= read -r v < \""+verFile+"\"\necho \"$v\"\n"), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := mgr.SetCustomPath("gemini", geminiBin); err != nil {
			t.Fatal(err)
		}

		npmArgsFile := filepath.Join(t.TempDir(), "npm.args")
		npmBin := filepath.Join(fakeBinDir, "npm")
		npmScript := "#!/bin/sh\necho \"$*\" > \"" + npmArgsFile + "\"\necho \"npm upgrading\"\necho \"2.5.0\" > \"" + verFile + "\"\n"
		if err := os.WriteFile(npmBin, []byte(npmScript), 0o700); err != nil {
			t.Fatal(err)
		}

		var logs []string
		updated, err := mgr.Upgrade(context.Background(), "gemini", func(line string) {
			logs = append(logs, line)
		})
		if err != nil {
			t.Fatalf("Upgrade npm failed: %v", err)
		}
		if updated.Version != "2.5.0" || updated.UpgradeMethod != UpgradeMethodNPM {
			t.Fatalf("expected gemini 2.5.0 via npm, got %+v", updated)
		}
		rawArgs, err := os.ReadFile(npmArgsFile)
		if err != nil {
			t.Fatal(err)
		}
		if strings.TrimSpace(string(rawArgs)) != "install -g @google/gemini-cli@latest" {
			t.Fatalf("unexpected npm args: %q", string(rawArgs))
		}
		if !slices.Contains(logs, "npm upgrading") {
			t.Fatalf("expected npm log output, got %v", logs)
		}
	})

	t.Run("sandbox_install_from_desktop_bridge", func(t *testing.T) {
		solirHome := t.TempDir()
		userHome := t.TempDir()
		appsDir := filepath.Join(t.TempDir(), "Applications")
		t.Setenv("PATH", t.TempDir())

		policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := policy.SetDiscovery(true, false); err != nil {
			t.Fatal(err)
		}
		mgr, err := OpenManager(solirHome, userHome, policy)
		if err != nil {
			t.Fatal(err)
		}
		mgr.systemAppsDir = appsDir

		agyPlist := filepath.Join(appsDir, "Antigravity.app", "Contents", "Info.plist")
		if err := os.MkdirAll(filepath.Dir(agyPlist), 0o700); err != nil {
			t.Fatal(err)
		}
		plistXML := `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>2.40.0</string></dict></plist>`
		if err := os.WriteFile(agyPlist, []byte(plistXML), 0o600); err != nil {
			t.Fatal(err)
		}

		for i := range mgr.specs {
			if mgr.specs[i].ID == "agy" {
				mgr.specs[i].Methods = []InstallMethod{{
					Kind:    MethodOfficialBinary,
					Label:   "Test Sandbox Install",
					Command: `echo "installing sandbox agy" && printf '#!/bin/sh\necho 1.9.0\n' > "$SOLIR_SANDBOX_BIN/agy" && chmod 700 "$SOLIR_SANDBOX_BIN/agy"`,
				}}
			}
		}

		before := indexToolEntries(mgr.List().Tools)["agy"]
		if before.Source != SourceDesktopBridge || before.UpgradeMethod != UpgradeMethodSandboxInstall {
			t.Fatalf("expected desktop_bridge with sandbox_install, got %+v", before)
		}

		var logs []string
		updated, err := mgr.Upgrade(context.Background(), "agy", func(line string) {
			logs = append(logs, line)
		})
		if err != nil {
			t.Fatalf("Upgrade sandbox_install failed: %v", err)
		}
		if !updated.Installed || updated.Source != SourceSandbox || updated.Version != "1.9.0" || updated.UpgradeMethod != UpgradeMethodSandbox {
			t.Fatalf("expected sandbox agy v1.9.0 after sandbox_install, got %+v", updated)
		}
		if !slices.Contains(logs, "installing sandbox agy") {
			t.Fatalf("expected sandbox install log line, got %v", logs)
		}
	})
}

func indexToolEntries(entries []ToolEntry) map[string]ToolEntry {
	out := make(map[string]ToolEntry, len(entries))
	for _, e := range entries {
		out[e.ID] = e
	}
	return out
}
