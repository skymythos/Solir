package sandbox

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"go.uber.org/goleak"
)

func TestMain(m *testing.M) {
	goleak.VerifyTestMain(m)
}

func TestPolicyStoreProtectedPathsAndRelocation(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	store, err := OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatalf("OpenPolicyStore: %v", err)
	}

	if store.Snapshot().Discovery.AllowPathScan || store.Snapshot().Discovery.AllowAuthCheck {
		t.Fatalf("expected zero-silent-scan defaults")
	}

	for _, bad := range []string{
		filepath.Join(userHome, ".ssh"),
		filepath.Join(userHome, ".aws"),
		filepath.Join(userHome, "Desktop"),
		filepath.Join(userHome, "project", ".env"),
		userHome,
		"/",
	} {
		if _, err := store.GrantPath(PathGrant{Path: bad, Access: AccessReadOnly, Scope: ScopeProject}); err == nil {
			t.Fatalf("expected protected path %q to be rejected", bad)
		}
	}

	customRoot := filepath.Join(t.TempDir(), "custom-sandbox")
	snap, err := store.MoveRoot(customRoot)
	if err != nil {
		t.Fatalf("MoveRoot: %v", err)
	}
	if !snap.IsCustomRoot || snap.RootPath != customRoot {
		t.Fatalf("unexpected custom root state: %+v", snap)
	}

	if store.Snapshot().ComputerUse.Enabled || store.Snapshot().ComputerUse.PermissionMode != "standard" {
		t.Fatalf("expected ComputerUse disabled & standard mode by default: %+v", store.Snapshot().ComputerUse)
	}
	enabledSnap, err := store.SetComputerUse(true)
	if err != nil {
		t.Fatalf("SetComputerUse(true): %v", err)
	}
	if !enabledSnap.ComputerUse.Enabled || enabledSnap.ComputerUse.UpdatedAtUnix == 0 || enabledSnap.ComputerUse.PermissionMode != "standard" {
		t.Fatalf("unexpected enabled ComputerUse state: %+v", enabledSnap.ComputerUse)
	}
	reloaded, err := OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatalf("reopen PolicyStore: %v", err)
	}
	if !reloaded.Snapshot().ComputerUse.Enabled {
		t.Fatal("expected ComputerUse policy to persist across reopen")
	}
	disabledSnap, err := reloaded.SetComputerUse(false)
	if err != nil {
		t.Fatalf("SetComputerUse(false): %v", err)
	}
	if disabledSnap.ComputerUse.Enabled || disabledSnap.ComputerUse.UpdatedAtUnix != 0 {
		t.Fatalf("expected disabled ComputerUse state: %+v", disabledSnap.ComputerUse)
	}
}

func TestNetworkProxyAllowlistAndJustInTimeElevation(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	store, err := OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatalf("OpenPolicyStore: %v", err)
	}

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("proxied-ok"))
	}))
	defer upstream.Close()

	var asked atomic.Int32
	proxy, err := StartNetworkProxy(store, func(_ context.Context, host, _ string) (GrantScope, error) {
		asked.Add(1)
		if host == "denied.example.test" {
			return ScopeDeny, nil
		}
		return ScopeOnce, nil
	})
	if err != nil {
		t.Fatalf("StartNetworkProxy: %v", err)
	}
	defer func() { _ = proxy.Close() }()

	proxyURL, _ := url.Parse(proxy.URL())
	transport := &http.Transport{Proxy: http.ProxyURL(proxyURL), DisableKeepAlives: true}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport}

	// Denied unknown host triggers approval callback and returns 403
	req, _ := http.NewRequest(http.MethodGet, "http://denied.example.test/", nil)
	resp, err := client.Do(req)
	if err != nil || resp == nil {
		t.Fatalf("proxy request failed: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for denied domain, got %d", resp.StatusCode)
	}
	if asked.Load() != 1 {
		t.Fatalf("expected approval callback once, got %d", asked.Load())
	}

	for i := range int32(2) {
		if !proxy.authorizeHost(t.Context(), "once.example.test") || asked.Load() != 2+i {
			t.Fatal("a single approval must not authorize another connection")
		}
	}

	// Loopback upstream passes seamlessly
	resp2, err := client.Get(upstream.URL)
	if err != nil || resp2 == nil {
		t.Fatalf("upstream via proxy: %v", err)
	}
	_ = resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for localhost upstream, got %d", resp2.StatusCode)
	}
}

func TestDefaultAllowedDomainsIncludesAntigravityHosts(t *testing.T) {
	store, err := OpenPolicyStore(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatalf("OpenPolicyStore: %v", err)
	}
	for _, host := range []string{
		"oauth2.googleapis.com",
		"accounts.google.com",
		"aicode.googleapis.com",
		"cloudcode-pa.googleapis.com",
		"daily-cloudcode-pa.googleapis.com",
	} {
		if !store.IsDomainAllowed(host, "") {
			t.Fatalf("expected %q to be in DefaultAllowedDomains", host)
		}
	}
	if store.IsDomainAllowed("evil.example.test", "") {
		t.Fatalf("expected unknown host evil.example.test to be denied by default")
	}
}

func TestImportHostAuthCopiesWithoutMutatingHost(t *testing.T) {
	root := t.TempDir()
	userHome := t.TempDir()
	claudeDir := filepath.Join(userHome, ".claude")
	if err := os.MkdirAll(claudeDir, 0o700); err != nil {
		t.Fatal(err)
	}
	credFile := filepath.Join(claudeDir, ".credentials.json")
	if err := os.WriteFile(credFile, []byte(`{"token":"demo"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	layout, err := NewLayout(root)
	if err != nil {
		t.Fatal(err)
	}
	copied, err := layout.ImportHostAuth(userHome, "default", "claude")
	if err != nil {
		t.Fatalf("ImportHostAuth: %v", err)
	}
	if len(copied) != 1 || copied[0] != ".claude/.credentials.json" {
		t.Fatalf("unexpected copied files: %v", copied)
	}
	dst := filepath.Join(layout.ProfileHome("default"), ".claude", ".credentials.json")
	if _, err := os.Stat(dst); err != nil {
		t.Fatalf("expected imported file in sandbox profile home: %v", err)
	}
}

func TestValidatePublicURLAndEnvUnset(t *testing.T) {
	blocked := []string{
		"http://127.0.0.1:8080/v1",
		"http://localhost:8080/v1",
		"http://[::1]:8080/v1",
		"http://10.0.0.1/v1",
		"http://172.16.0.1/v1",
		"http://192.168.1.1/v1",
		"http://169.254.169.254/latest/meta-data",
		"http://100.64.0.1/v1",
		"http://metadata.google.internal/v1",
		"https://user:pass@api.example.com/v1",
	}
	for _, raw := range blocked {
		if err := ValidatePublicURL(raw); err == nil {
			t.Fatalf("expected SSRF URL %q to be rejected", raw)
		}
	}
	if err := ValidatePublicURL("https://api.example.com/v1"); err != nil {
		t.Fatalf("expected public URL to pass, got %v", err)
	}

	t.Setenv("SOLIR_TEST_SHOULD_UNSET", "leaked-value")
	layout, err := NewLayout(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	env := buildSandboxEnv(ExecSpec{
		Layout:   layout,
		EnvUnset: []string{"SOLIR_TEST_SHOULD_UNSET"},
		Env:      map[string]string{"SOLIR_TEST_KEPT": "ok"},
	}, layout.ProfileHome("default"), layout.Root, layout.Root)
	for _, entry := range env {
		if strings.HasPrefix(entry, "SOLIR_TEST_SHOULD_UNSET=") {
			t.Fatalf("expected SOLIR_TEST_SHOULD_UNSET to be stripped, found %q", entry)
		}
	}
}

func FuzzValidateGrantPath(f *testing.F) {
	f.Add("/tmp/workspace", "/Users/alice")
	f.Add("/Users/alice/.ssh", "/Users/alice")
	f.Add("/Users/alice/Desktop/notes", "/Users/alice")
	f.Add("/etc/passwd", "/Users/alice")
	f.Add("/tmp/a\nb", "/Users/alice")
	f.Add("/tmp/a\x00b", "/Users/alice")

	f.Fuzz(func(t *testing.T, candidate, userHome string) {
		err := ValidateGrantPath(candidate, userHome)
		if err != nil {
			return
		}
		if strings.ContainsAny(candidate, "\x00\r\n") {
			t.Fatalf("ValidateGrantPath allowed control char in %q", candidate)
		}
		lower := strings.ToLower(filepath.ToSlash(filepath.Clean(candidate)))
		for _, seg := range ProtectedPathSegments {
			if strings.Contains(lower, seg) {
				t.Fatalf("ValidateGrantPath allowed protected segment %q in %q", seg, candidate)
			}
		}
	})
}

func TestBuildSandboxEnvOverridesToolTempDirs(t *testing.T) {
	t.Setenv("TMPDIR", "/tmp")
	t.Setenv("TEMP", "/tmp")
	t.Setenv("TMP", "/tmp")
	t.Setenv("CLAUDE_CODE_TMPDIR", "/tmp")
	t.Setenv("CLAUDE_TMPDIR", "/tmp")
	t.Setenv("XDG_RUNTIME_DIR", "/tmp/host-runtime")

	layout, err := NewLayout(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cfgDir, tmpDir, _, err := layout.EnsureSessionDirs("sess-env-1")
	if err != nil {
		t.Fatal(err)
	}
	env := buildSandboxEnv(ExecSpec{
		Layout: layout,
	}, layout.ProfileHome("default"), cfgDir, tmpDir)

	got := make(map[string]string, len(env))
	for _, entry := range env {
		if k, v, ok := strings.Cut(entry, "="); ok {
			got[k] = v
		}
	}
	for _, key := range []string{"TMPDIR", "TEMP", "TMP", "CLAUDE_CODE_TMPDIR", "CLAUDE_TMPDIR", "XDG_RUNTIME_DIR"} {
		if got[key] != tmpDir {
			t.Fatalf("expected %s=%q, got %q", key, tmpDir, got[key])
		}
	}
}

func TestBuildSandboxEnvDemotesShimsAndBindsToolchainRoots(t *testing.T) {
	userHome := t.TempDir()
	workspace := filepath.Join(userHome, "Github", "repo")
	miseShims := filepath.Join(userHome, ".local", "share", "mise", "shims")
	miseGoVer := filepath.Join(userHome, ".local", "share", "mise", "installs", "go", "1.27.5")
	miseGoBin := filepath.Join(miseGoVer, "bin")
	nvmOldBin := filepath.Join(userHome, ".nvm", "versions", "node", "v9.11.2", "bin")
	nvmNewBin := filepath.Join(userHome, ".nvm", "versions", "node", "v24.18.0", "bin")
	npmGlobalBin := filepath.Join(userHome, ".npm-global", "bin")
	npmCodexJS := filepath.Join(userHome, ".npm-global", "lib", "node_modules", "@openai", "codex", "bin", "codex.js")
	rustupDir := filepath.Join(userHome, ".rustup")
	uvPythonDir := filepath.Join(userHome, ".local", "share", "uv", "python")

	for _, dir := range []string{workspace, miseShims, miseGoBin, nvmOldBin, nvmNewBin, npmGlobalBin, filepath.Dir(npmCodexJS), rustupDir, uvPythonDir} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(miseGoVer, filepath.Join(filepath.Dir(miseGoVer), "global")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(npmCodexJS, []byte("#!/usr/bin/env node\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	codexLink := filepath.Join(npmGlobalBin, "codex")
	if err := os.Symlink(npmCodexJS, codexLink); err != nil {
		t.Fatal(err)
	}

	t.Setenv("PATH", strings.Join([]string{miseShims, "/usr/bin", "/bin"}, string(os.PathListSeparator)))

	layout, err := NewLayout(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	profileHome := layout.ProfileHome("default")
	cfgDir, tmpDir, _, err := layout.EnsureSessionDirs("sess-toolchain-env")
	if err != nil {
		t.Fatal(err)
	}
	env := buildSandboxEnv(ExecSpec{
		Layout:   layout,
		UserHome: userHome,
		WorkDir:  workspace,
		Binary:   codexLink,
	}, profileHome, cfgDir, tmpDir)

	got := make(map[string]string, len(env))
	for _, entry := range env {
		if k, v, ok := strings.Cut(entry, "="); ok {
			got[k] = v
		}
	}

	pathEntries := filepath.SplitList(got["PATH"])
	idxOf := func(target string) int {
		resolved := ResolveWithExistingAncestor(target)
		return slices.IndexFunc(pathEntries, func(p string) bool {
			return p == target || ResolveWithExistingAncestor(p) == resolved
		})
	}
	binIdx := idxOf(layout.BinDir())
	companionIdx := idxOf(npmGlobalBin)
	goIdx := idxOf(miseGoBin)
	nvmNewIdx := idxOf(nvmNewBin)
	nvmOldIdx := idxOf(nvmOldBin)
	shimIdx := idxOf(miseShims)
	if binIdx < 0 || companionIdx < 0 || goIdx < 0 || nvmNewIdx < 0 || nvmOldIdx < 0 || shimIdx < 0 {
		t.Fatalf("missing expected toolchain dirs in sandbox PATH: %v", pathEntries)
	}
	if binIdx >= companionIdx || companionIdx >= shimIdx || goIdx >= shimIdx || nvmNewIdx >= nvmOldIdx || nvmOldIdx >= shimIdx {
		t.Fatalf("unexpected PATH priority order: %v", pathEntries)
	}

	if got["XDG_STATE_HOME"] != filepath.Join(profileHome, ".local", "state") {
		t.Fatalf("unexpected XDG_STATE_HOME: %q", got["XDG_STATE_HOME"])
	}
	if got["MISE_DATA_DIR"] != filepath.Join(userHome, ".local", "share", "mise") {
		t.Fatalf("unexpected MISE_DATA_DIR: %q", got["MISE_DATA_DIR"])
	}
	if got["MISE_IGNORED_CONFIG_PATHS"] != filepath.Join(userHome, ".config", "mise") {
		t.Fatalf("unexpected MISE_IGNORED_CONFIG_PATHS: %q", got["MISE_IGNORED_CONFIG_PATHS"])
	}
	if got["MISE_CEILING_PATHS"] != workspace {
		t.Fatalf("unexpected MISE_CEILING_PATHS: %q", got["MISE_CEILING_PATHS"])
	}
	if got["RUSTUP_HOME"] != rustupDir {
		t.Fatalf("unexpected RUSTUP_HOME: %q", got["RUSTUP_HOME"])
	}
	if got["UV_PYTHON_INSTALL_DIR"] != uvPythonDir {
		t.Fatalf("unexpected UV_PYTHON_INSTALL_DIR: %q", got["UV_PYTHON_INSTALL_DIR"])
	}
}
