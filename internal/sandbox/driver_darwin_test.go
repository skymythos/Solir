//go:build darwin

package sandbox

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDarwinSeatbeltEnforcesDualBoundaryIsolation(t *testing.T) {
	if _, err := os.Stat("/usr/bin/sandbox-exec"); err != nil {
		t.Skip("sandbox-exec unavailable")
	}

	root := filepath.Join(t.TempDir(), "sandbox-root")
	userHome := t.TempDir()
	workspace := filepath.Join(t.TempDir(), "workspace")
	roRef := filepath.Join(t.TempDir(), "readonly-ref")
	sshDir := filepath.Join(userHome, ".ssh")
	hostClaudeDir := filepath.Join(userHome, ".claude")
	hostKeychainDir := filepath.Join(userHome, "Library", "Keychains")

	for _, d := range []string{workspace, roRef, sshDir, hostClaudeDir, hostKeychainDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	roFile := filepath.Join(roRef, "spec.txt")
	sshKey := filepath.Join(sshDir, "id_ed25519")
	hostKeychainFile := filepath.Join(hostKeychainDir, "login.keychain-db")
	_ = os.WriteFile(roFile, []byte("reference-ok"), 0o600)
	_ = os.WriteFile(sshKey, []byte("TOP-SECRET-KEY"), 0o600)
	_ = os.WriteFile(hostKeychainFile, []byte("HOST-KEYCHAIN"), 0o600)

	layout, err := NewLayout(root)
	if err != nil {
		t.Fatal(err)
	}
	drv := NewDefaultDriver()

	baseSpec := ExecSpec{
		SessionID: "sess-sb-1",
		ProfileID: "default",
		WorkDir:   workspace,
		Layout:    layout,
		UserHome:  userHome,
		Grants: []PathGrant{
			{Path: roRef, Access: AccessReadOnly, Scope: ScopeProject},
		},
	}

	// 1. Writing inside granted workspace + isolated HOME succeeds
	spec1 := baseSpec
	spec1.Binary = "/bin/sh"
	spec1.Args = []string{"-c", `echo ok > "$PWD/edited.txt" && echo cfg > "$HOME/agent.cfg" && cat "$1"`, "--", roFile}
	p1, err := drv.Prepare(context.Background(), spec1)
	if err != nil {
		t.Fatalf("Prepare 1: %v", err)
	}
	defer p1.Cleanup()
	out1, err := p1.Cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out1), "reference-ok") {
		t.Fatalf("expected workspace write + R/O read to succeed, err=%v out=%q", err, string(out1))
	}

	// 2. Writing into R/O reference portal must fail with kernel EPERM
	spec2 := baseSpec
	spec2.Binary = "/bin/sh"
	spec2.Args = []string{"-c", `echo hack > "$1/evil.txt"`, "--", roRef}
	p2, err := drv.Prepare(context.Background(), spec2)
	if err != nil {
		t.Fatalf("Prepare 2: %v", err)
	}
	defer p2.Cleanup()
	if out2, err := p2.Cmd.CombinedOutput(); err == nil {
		t.Fatalf("expected R/O portal write to be denied by Seatbelt, got out=%q", string(out2))
	}

	// 3. Reading protected ~/.ssh must fail with kernel EPERM
	spec3 := baseSpec
	spec3.Binary = "/bin/sh"
	spec3.Args = []string{"-c", `cat "$1"`, "--", sshKey}
	p3, err := drv.Prepare(context.Background(), spec3)
	if err != nil {
		t.Fatalf("Prepare 3: %v", err)
	}
	defer p3.Cleanup()
	if out3, err := p3.Cmd.CombinedOutput(); err == nil {
		t.Fatalf("expected ~/.ssh read to be denied by Seatbelt, got out=%q", string(out3))
	}

	// 4. Writing host ~/.claude must fail with kernel EPERM (INV-12)
	spec4 := baseSpec
	spec4.Binary = "/bin/sh"
	spec4.Args = []string{"-c", `echo pollute > "$1/settings.json"`, "--", hostClaudeDir}
	p4, err := drv.Prepare(context.Background(), spec4)
	if err != nil {
		t.Fatalf("Prepare 4: %v", err)
	}
	defer p4.Cleanup()
	if out4, err := p4.Cmd.CombinedOutput(); err == nil {
		t.Fatalf("expected host ~/.claude write to be denied by Seatbelt, got out=%q", string(out4))
	}

	// 5. Adversarial symlink escape: symlink inside workspace pointing to ~/.ssh must fail at BOTH policy & kernel layers
	sshDirLink := filepath.Join(workspace, "ssh-dir-escape")
	sshKeyLink := filepath.Join(workspace, "ssh-key-escape")
	if err := os.Symlink(sshDir, sshDirLink); err != nil {
		t.Fatalf("symlink sshDir: %v", err)
	}
	if err := os.Symlink(sshKey, sshKeyLink); err != nil {
		t.Fatalf("symlink sshKey: %v", err)
	}
	if err := ValidateGrantPath(sshDirLink, userHome); err == nil {
		t.Fatalf("ValidateGrantPath must reject symlink pointing to protected ~/.ssh")
	}
	spec5 := baseSpec
	spec5.Binary = "/bin/sh"
	spec5.Args = []string{"-c", `cat "$1"`, "--", sshKeyLink}
	p5, err := drv.Prepare(context.Background(), spec5)
	if err != nil {
		t.Fatalf("Prepare 5: %v", err)
	}
	defer p5.Cleanup()
	if out5, err := p5.Cmd.CombinedOutput(); err == nil {
		t.Fatalf("expected symlink escape to ~/.ssh to be denied by Seatbelt, got out=%q", string(out5))
	}

	// 6. Reading host ~/Library/Keychains must fail with kernel EPERM even though system /Library/Keychains is readable
	spec6 := baseSpec
	spec6.Binary = "/bin/sh"
	spec6.Args = []string{"-c", `cat "$1"`, "--", hostKeychainFile}
	p6, err := drv.Prepare(context.Background(), spec6)
	if err != nil {
		t.Fatalf("Prepare 6: %v", err)
	}
	defer p6.Cleanup()
	if out6, err := p6.Cmd.CombinedOutput(); err == nil {
		t.Fatalf("expected host ~/Library/Keychains read to be denied by Seatbelt, got out=%q", string(out6))
	}
}

func TestDarwinSeatbeltAllowsCodexAppBundleExecutionAndDeniesHostCodexHome(t *testing.T) {
	root := filepath.Join(t.TempDir(), "sandbox-root")
	userHome := t.TempDir()
	layout, err := NewLayout(root)
	if err != nil {
		t.Fatal(err)
	}
	codexBin := "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"
	profile := renderSeatbeltProfile(ExecSpec{
		SessionID: "sess-codex-sb",
		ProfileID: "default",
		Binary:    codexBin,
		Layout:    layout,
		UserHome:  userHome,
	}, layout.ProfileHome("default"), t.TempDir())

	if !strings.Contains(profile, `(allow file-read* file-map-executable (literal "`+codexBin+`"))`) {
		t.Fatalf("expected binary executable allow rule for ChatGPT.app codex, got:\n%s", profile)
	}
	if !strings.Contains(profile, `(allow file-read* file-map-executable (subpath "/Applications/ChatGPT.app/Contents/Resources/codex-cli"))`) {
		t.Fatalf("expected companion codex-cli bundle rule, got:\n%s", profile)
	}
	if !strings.Contains(profile, `(deny file-read* file-write* (subpath "`+filepath.Join(userHome, ".codex")+`"))`) {
		t.Fatalf("expected host ~/.codex deny rule, got:\n%s", profile)
	}
}

func TestDarwinSeatbeltAllowsLocalhostLookupAndHostsRead(t *testing.T) {
	if _, err := os.Stat("/usr/bin/sandbox-exec"); err != nil {
		t.Skip("sandbox-exec unavailable")
	}

	root := filepath.Join(t.TempDir(), "sandbox-root")
	layout, err := NewLayout(root)
	if err != nil {
		t.Fatal(err)
	}
	tmpDir := t.TempDir()
	profileHome := layout.ProfileHome("default")
	profile := renderSeatbeltProfile(ExecSpec{
		SessionID: "sess-dns-1",
		ProfileID: "default",
		Layout:    layout,
	}, profileHome, tmpDir)
	for _, want := range []string{
		`/private/etc/hosts`,
		`/private/var/run/mDNSResponder`,
		`/private/etc/ssl`,
		`/Library/Keychains`,
	} {
		if !strings.Contains(profile, want) {
			t.Fatalf("expected Seatbelt profile to contain %q, got:\n%s", want, profile)
		}
	}

	drv := NewDefaultDriver()
	workspace := filepath.Join(t.TempDir(), "workspace")
	if err := os.MkdirAll(workspace, 0o700); err != nil {
		t.Fatal(err)
	}
	p, err := drv.Prepare(context.Background(), ExecSpec{
		SessionID: "sess-dns-1",
		ProfileID: "default",
		WorkDir:   workspace,
		Binary:    "/bin/sh",
		Args:      []string{"-c", `cat /etc/hosts >/dev/null && /usr/bin/dscacheutil -q host -a name localhost`},
		Layout:    layout,
		UserHome:  t.TempDir(),
	})
	if err != nil {
		t.Fatalf("Prepare: %v", err)
	}
	defer p.Cleanup()
	out, err := p.Cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "127.0.0.1") {
		t.Fatalf("expected localhost lookup inside Seatbelt to succeed with 127.0.0.1, err=%v out=%q", err, string(out))
	}
}

func TestDarwinSeatbeltComputerUseSocketRules(t *testing.T) {
	root := filepath.Join(t.TempDir(), "sandbox-root")
	layout, err := NewLayout(root)
	if err != nil {
		t.Fatal(err)
	}
	tmpDir := t.TempDir()
	profileHome := layout.ProfileHome("default")

	disabledProfile := renderSeatbeltProfile(ExecSpec{
		SessionID: "sess-cua-off",
		ProfileID: "default",
		Layout:    layout,
	}, profileHome, tmpDir)
	if strings.Contains(disabledProfile, "unix-socket") {
		t.Fatalf("did not expect unix-socket rule when ComputerUse is disabled:\n%s", disabledProfile)
	}

	sockPath := filepath.Join(tmpDir, "solir-cua.sock")
	binPath := filepath.Join(tmpDir, "cua-driver")
	enabledProfile := renderSeatbeltProfile(ExecSpec{
		SessionID:         "sess-cua-on",
		ProfileID:         "default",
		Layout:            layout,
		ComputerUseSocket: sockPath,
		ComputerUseBinary: binPath,
	}, profileHome, tmpDir)
	if !strings.Contains(enabledProfile, `(allow network-outbound (local unix-socket (literal "`+sockPath+`")))`) {
		t.Fatalf("expected explicit literal unix-socket Seatbelt rule, got:\n%s", enabledProfile)
	}
	if !strings.Contains(enabledProfile, `(allow file-read* file-map-executable (literal "`+binPath+`"))`) {
		t.Fatalf("expected explicit literal cua-driver binary rule, got:\n%s", enabledProfile)
	}
}

func TestDarwinSeatbeltCoordinatorSocketRules(t *testing.T) {
	root := filepath.Join(t.TempDir(), "sandbox-root")
	layout, err := NewLayout(root)
	if err != nil {
		t.Fatal(err)
	}
	tmpDir := t.TempDir()
	profileHome := layout.ProfileHome("default")

	sockPath := filepath.Join(tmpDir, "coordinator.sock")
	binPath := filepath.Join(tmpDir, "solird")
	profile := renderSeatbeltProfile(ExecSpec{
		SessionID:         "sess-coord-on",
		ProfileID:         "default",
		Layout:            layout,
		CoordinatorSocket: sockPath,
		CoordinatorBinary: binPath,
	}, profileHome, tmpDir)
	if !strings.Contains(profile, `(allow file-read* file-map-executable (literal "`+binPath+`"))`) {
		t.Fatalf("expected coordinator binary rule, got:\n%s", profile)
	}
	if !strings.Contains(profile, `(allow file-read* file-write* (literal "`+sockPath+`"))`) {
		t.Fatalf("expected coordinator socket read/write rule, got:\n%s", profile)
	}
	if !strings.Contains(profile, `(allow network-outbound (local unix-socket (literal "`+sockPath+`")))`) {
		t.Fatalf("expected coordinator unix-socket outbound rule, got:\n%s", profile)
	}
}

func FuzzRenderSeatbeltProfile(f *testing.F) {
	f.Add(`/tmp/work"dir`)
	f.Add(`/tmp/work\dir`)
	f.Add("/tmp/work\n(allow default)")
	f.Add(`/tmp/work") (allow default) ("`)

	f.Fuzz(func(t *testing.T, rawPath string) {
		escaped, ok := escapeSBPLString(rawPath)
		if !ok {
			return
		}
		if strings.ContainsAny(escaped, "\x00\r\n") {
			t.Fatalf("escapeSBPLString leaked newline/NUL: %q", escaped)
		}
		for i := 0; i < len(escaped); i++ {
			if escaped[i] != '"' {
				continue
			}
			bs := 0
			for j := i - 1; j >= 0 && escaped[j] == '\\'; j-- {
				bs++
			}
			if bs%2 == 0 {
				t.Fatalf("unescaped quote in SBPL string %q (from %q)", escaped, rawPath)
			}
		}
	})
}

func TestDarwinSeatbeltAllowsPTYAndSystemGit(t *testing.T) {
	if _, err := os.Stat("/usr/bin/sandbox-exec"); err != nil {
		t.Skip("sandbox-exec unavailable")
	}

	root := filepath.Join(t.TempDir(), "sandbox-root")
	userHome := t.TempDir()
	workspace := filepath.Join(t.TempDir(), "workspace")
	if err := os.MkdirAll(workspace, 0o700); err != nil {
		t.Fatal(err)
	}
	layout, err := NewLayout(root)
	if err != nil {
		t.Fatal(err)
	}
	drv := NewDefaultDriver()

	ptySpec := ExecSpec{
		SessionID: "sess-pty-1",
		ProfileID: "default",
		WorkDir:   workspace,
		Binary:    "/usr/bin/script",
		Args:      []string{"-q", "/dev/null", "/bin/echo", "PTY_OK"},
		Layout:    layout,
		UserHome:  userHome,
	}
	p1, err := drv.Prepare(context.Background(), ptySpec)
	if err != nil {
		t.Fatalf("Prepare pty: %v", err)
	}
	defer p1.Cleanup()
	out1, err := p1.Cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out1), "PTY_OK") {
		t.Fatalf("expected PTY command to succeed under Seatbelt, err=%v out=%q", err, string(out1))
	}

	gitSpec := ExecSpec{
		SessionID: "sess-git-1",
		ProfileID: "default",
		WorkDir:   workspace,
		Binary:    "/usr/bin/git",
		Args:      []string{"--version"},
		Layout:    layout,
		UserHome:  userHome,
	}
	p2, err := drv.Prepare(context.Background(), gitSpec)
	if err != nil {
		t.Fatalf("Prepare git: %v", err)
	}
	defer p2.Cleanup()
	out2, err := p2.Cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out2), "git version") {
		t.Fatalf("expected git --version to succeed under Seatbelt, err=%v out=%q", err, string(out2))
	}
}

func TestDarwinSeatbeltReadOnlyWorkDirBlocksRepoWrites(t *testing.T) {
	if _, err := os.Stat("/usr/bin/sandbox-exec"); err != nil {
		t.Skip("sandbox-exec unavailable")
	}

	root := filepath.Join(t.TempDir(), "sandbox-root")
	userHome := t.TempDir()
	workspace := filepath.Join(t.TempDir(), "workspace")
	if err := os.MkdirAll(workspace, 0o700); err != nil {
		t.Fatal(err)
	}
	readmePath := filepath.Join(workspace, "README.md")
	if err := os.WriteFile(readmePath, []byte("repo-readme"), 0o600); err != nil {
		t.Fatal(err)
	}
	layout, err := NewLayout(root)
	if err != nil {
		t.Fatal(err)
	}
	drv := NewDefaultDriver()

	roSpec := ExecSpec{
		SessionID:       "sess-ro-workdir-1",
		ProfileID:       "default",
		WorkDir:         workspace,
		ReadOnlyWorkDir: true,
		Layout:          layout,
		UserHome:        userHome,
		Binary:          "/bin/sh",
		Args:            []string{"-c", `cat "$1" && echo cfg > "$HOME/cfg.txt" && echo tmp > "$TMPDIR/tmp.txt"`, "--", readmePath},
	}
	p1, err := drv.Prepare(context.Background(), roSpec)
	if err != nil {
		t.Fatalf("Prepare read+home+tmp: %v", err)
	}
	defer p1.Cleanup()
	out1, err := p1.Cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out1), "repo-readme") {
		t.Fatalf("expected WorkDir read and HOME/TMPDIR writes to succeed, err=%v out=%q", err, string(out1))
	}

	writeSpec := roSpec
	writeSpec.Args = []string{"-c", `echo mutate > "$1/blocked.txt"`, "--", workspace}
	p2, err := drv.Prepare(context.Background(), writeSpec)
	if err != nil {
		t.Fatalf("Prepare write block: %v", err)
	}
	defer p2.Cleanup()
	if out2, err := p2.Cmd.CombinedOutput(); err == nil {
		t.Fatalf("expected WorkDir write to be denied by Seatbelt when ReadOnlyWorkDir=true, got out=%q", string(out2))
	}
}

func TestDarwinSeatbeltIsolatesClaudeCodeTmpDir(t *testing.T) {
	if _, err := os.Stat("/usr/bin/sandbox-exec"); err != nil {
		t.Skip("sandbox-exec unavailable")
	}

	t.Setenv("CLAUDE_CODE_TMPDIR", "/tmp")
	t.Setenv("CLAUDE_TMPDIR", "/tmp")
	t.Setenv("XDG_RUNTIME_DIR", "/tmp")

	root := filepath.Join(t.TempDir(), "sandbox-root")
	userHome := t.TempDir()
	workspace := filepath.Join(t.TempDir(), "workspace")
	if err := os.MkdirAll(workspace, 0o700); err != nil {
		t.Fatal(err)
	}
	layout, err := NewLayout(root)
	if err != nil {
		t.Fatal(err)
	}
	drv := NewDefaultDriver()

	spec := ExecSpec{
		SessionID: "sess-claude-tmp-1",
		ProfileID: "default",
		WorkDir:   workspace,
		Layout:    layout,
		UserHome:  userHome,
		Binary:    "/bin/sh",
		Args:      []string{"-c", `test "$CLAUDE_CODE_TMPDIR" = "$TMPDIR" && test "$CLAUDE_TMPDIR" = "$TMPDIR" && test "$XDG_RUNTIME_DIR" = "$TMPDIR" && d="$CLAUDE_CODE_TMPDIR/claude-$(id -u)" && mkdir -p -m 700 "$d" && echo ok > "$d/probe.txt" && cat "$d/probe.txt"`},
	}
	p1, err := drv.Prepare(context.Background(), spec)
	if err != nil {
		t.Fatalf("Prepare 1: %v", err)
	}
	defer p1.Cleanup()
	out1, err := p1.Cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out1), "ok") {
		t.Fatalf("expected sandboxed CLAUDE_CODE_TMPDIR write to succeed, err=%v out=%q", err, string(out1))
	}

	denySpec := spec
	denySpec.Args = []string{"-c", `mkdir -p "/tmp/solir-claude-seatbelt-denied-$$"`}
	p2, err := drv.Prepare(context.Background(), denySpec)
	if err != nil {
		t.Fatalf("Prepare 2: %v", err)
	}
	defer p2.Cleanup()
	if out2, err := p2.Cmd.CombinedOutput(); err == nil {
		t.Fatalf("expected host /tmp write to remain denied by Seatbelt, got out=%q", string(out2))
	}
}

func TestDarwinSeatbeltIsolatesThreadAndHostSecrets(t *testing.T) {
	t.Setenv("SOLIR_HOST_SECRET", "secret")
	layout, err := NewLayout(filepath.Join(t.TempDir(), "sandbox"))
	if err != nil {
		t.Fatal(err)
	}
	orig := t.TempDir()
	own := filepath.Join(layout.Root, "worktrees", "proj", "own")
	sibling := filepath.Join(layout.Root, "worktrees", "proj", "other")
	for _, dir := range []string{own, sibling, orig} {
		if err := os.MkdirAll(filepath.Join(dir, ".git"), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "source"), []byte("data"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	spec := ExecSpec{SessionID: "own", ProfileID: "default", Binary: "/bin/sh", Layout: layout, UserHome: t.TempDir(), WorkDir: own,
		Grants: []PathGrant{{Path: orig, ProjectID: "proj", Scope: ScopeProject, Access: AccessReadWrite}},
		Args: []string{"-c", `
 test -z "$SOLIR_HOST_SECRET" || exit 1
 git --version > "$TMPDIR/version" 2> "$TMPDIR/git-error" || { cat "$TMPDIR/git-error"; exit 6; }
 if grep -q xcrun_db "$TMPDIR/git-error"; then cat "$TMPDIR/git-error"; exit 7; fi
 cat source && echo startup > own || exit 2
 if echo data > .git/config; then exit 3; fi
 for dir in "$1" "$2"; do
 if cat "$dir/source"; then exit 4; fi
 if echo write > "$dir/write"; then exit 5; fi
 done
 `, "--", orig, sibling}}
	p, err := NewDefaultDriver().Prepare(t.Context(), spec)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Cleanup()
	if out, err := p.Cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
}

func TestDarwinSeatbeltAllowsVersionedXcodeBundles(t *testing.T) {
	layout, err := NewLayout(filepath.Join(t.TempDir(), "sandbox-root"))
	if err != nil {
		t.Fatal(err)
	}
	profile := renderSeatbeltProfile(
		ExecSpec{SessionID: "sess-xcode-regex", ProfileID: "default", Layout: layout},
		t.TempDir(),
		t.TempDir(),
	)
	expectedRule := `(regex #"^/Applications/Xcode((_| |-)[0-9][0-9.]*|-beta)?\.app/Contents(/|$)")`
	if !strings.Contains(profile, expectedRule) {
		t.Fatalf("expected versioned Xcode regex rule %q in profile:\n%s", expectedRule, profile)
	}

	if _, err := os.Stat("/usr/bin/sandbox-exec"); err != nil {
		t.Skip("sandbox-exec unavailable")
	}
	dirs, err := filepath.Glob("/Applications/Xcode*.app/Contents/Developer")
	if err != nil {
		t.Fatal(err)
	}
	if len(dirs) == 0 {
		t.Skip("Xcode unavailable")
	}
	devDir := dirs[0]

	workspace := filepath.Join(t.TempDir(), "workspace")
	if err := os.MkdirAll(workspace, 0o700); err != nil {
		t.Fatal(err)
	}
	drv := NewDefaultDriver()
	spec := ExecSpec{
		SessionID: "sess-xcode-versioned-git",
		ProfileID: "default",
		WorkDir:   workspace,
		Binary:    "/usr/bin/git",
		Args:      []string{"--version"},
		Env:       map[string]string{"DEVELOPER_DIR": devDir},
		Layout:    layout,
		UserHome:  t.TempDir(),
	}
	prepared, err := drv.Prepare(context.Background(), spec)
	if err != nil {
		t.Fatalf("Prepare git with DEVELOPER_DIR=%s: %v", devDir, err)
	}
	defer prepared.Cleanup()
	out, err := prepared.Cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "git version") {
		t.Fatalf("expected git --version to succeed with DEVELOPER_DIR=%s under Seatbelt, err=%v out=%q", devDir, err, string(out))
	}
}

func TestOfflineSeatbeltHasNoLoopbackOrHostToolchain(t *testing.T) {
	dir := t.TempDir()
	spec, err := (OfflineTool{UserHome: dir, WorkDir: filepath.Join(dir, "copy"), Binary: "/usr/bin/clangd"}).spec(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	spec.AllowDirect = true
	profile := renderSeatbeltProfile(spec, spec.Layout.ProfileHome("default"), t.TempDir())
	if strings.Contains(profile, "(allow network") || !strings.HasSuffix(profile, "(deny network*)\n") {
		t.Fatal(profile)
	}
}

func TestDarwinACPInstallBoundaries(t *testing.T) {
	if _, err := os.Stat("/usr/bin/sandbox-exec"); err != nil {
		t.Skip("sandbox-exec unavailable")
	}
	home := t.TempDir()
	layout, err := NewLayout(filepath.Join(t.TempDir(), "agent-root"))
	if err != nil {
		t.Fatal(err)
	}
	write := func(path, text string, mode os.FileMode) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), mode); err != nil {
			t.Fatal(err)
		}
	}
	auth := filepath.Join(home, ".grok", "auth.json")
	write(auth, "private", 0o600)
	write(filepath.Join(home, ".dsh", ".credentials.yaml"), "private", 0o600)
	write(filepath.Join(home, ".qwen", "oauth_creds.json"), "private", 0o600)
	sibling := filepath.Join(layout.Root, "lib", "node_modules", "unrelated", "payload")
	write(sibling, "private", 0o600)
	for _, row := range []struct{ name, pkg string }{{"grok", ""}, {"qwen", "@qwen-code/qwen-code"}, {"dsh", "@deepseek-ai/dsh"}} {
		t.Run(row.name, func(t *testing.T) {
			bin := filepath.Join(layout.BinDir(), row.name)
			module := filepath.Join(layout.Root, "lib", "node_modules", row.pkg)
			target := filepath.Join(module, "bin", "cli")
			if row.name == "grok" {
				bin = filepath.Join(home, ".grok", "bin", "grok")
				target = filepath.Join(home, ".grok", "downloads", "grok-macos-aarch64")
			}
			if err := os.MkdirAll(filepath.Dir(bin), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(target, bin); err != nil {
				t.Fatal(err)
			}
			check := `#!/bin/sh
for path in "$1/.grok/auth.json" "$1/.qwen/oauth_creds.json" "$1/.dsh/.credentials.yaml" "$2"; do
  if cat "$path" 2>/dev/null; then exit 41; fi
done
`
			if row.pkg != "" {
				write(filepath.Join(module, "lib", "main.js"), "ready", 0o600)
				check += `cat "$3/lib/main.js"`
			} else {
				check += "printf ready"
			}
			write(target, check, 0o700)
			cmd, err := NewDefaultDriver().Prepare(t.Context(), ExecSpec{
				Layout: layout, UserHome: home, ProfileID: "default", SessionID: row.name, WorkDir: t.TempDir(), ReadOnlyWorkDir: true,
				Binary: bin, Args: []string{home, sibling, module},
			})
			if err != nil {
				t.Fatal(err)
			}
			defer cmd.Cleanup()
			out, err := cmd.Cmd.CombinedOutput()
			if err != nil || string(out) != "ready" {
				t.Fatalf("runtime launch: %q %v", out, err)
			}
		})
	}
}

func TestDarwinSeatbeltHidesHostHomeMetadataAndRunsShebangToolInHomeWorkspace(t *testing.T) {
	if _, err := os.Stat("/usr/bin/sandbox-exec"); err != nil {
		t.Skip("sandbox-exec unavailable")
	}

	userHome := t.TempDir()
	workspace := filepath.Join(userHome, "Github", "skybot")
	layout, err := NewLayout(filepath.Join(userHome, ".solir", "sandbox"))
	if err != nil {
		t.Fatal(err)
	}
	write := func(path, text string, mode os.FileMode) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), mode); err != nil {
			t.Fatal(err)
		}
	}

	write(filepath.Join(workspace, "README.md"), "workspace-ok", 0o600)
	miseConfig := filepath.Join(userHome, ".config", "mise", "config.toml")
	npmrc := filepath.Join(userHome, ".npmrc")
	toolVersions := filepath.Join(userHome, ".tool-versions")
	sshKey := filepath.Join(userHome, ".ssh", "id_ed25519")
	write(miseConfig, "[env]\nSECRET = \"host-secret\"\n", 0o600)
	write(npmrc, "//registry.npmjs.org/:_authToken=secret\n", 0o600)
	write(toolVersions, "nodejs 20.0.0\n", 0o600)
	write(sshKey, "PRIVATE-KEY\n", 0o600)

	miseBin := filepath.Join(userHome, ".local", "bin", "mise")
	write(miseBin, `#!/bin/sh
set -eu
cur="$PWD"
while [ "$cur" != "/" ]; do
  if [ -f "$cur/.config/mise/config.toml" ]; then
    cat "$cur/.config/mise/config.toml"
    exit 42
  fi
  if [ -f "$cur/.tool-versions" ] || [ -f "$cur/.npmrc" ]; then
    exit 43
  fi
  cur=$(dirname "$cur")
done
printf "mise-shim-clean"
`, 0o755)
	shimDir := filepath.Join(userHome, ".local", "share", "mise", "shims")
	if err := os.MkdirAll(shimDir, 0o700); err != nil {
		t.Fatal(err)
	}
	shimNode := filepath.Join(shimDir, "node")
	if err := os.Symlink(miseBin, shimNode); err != nil {
		t.Fatal(err)
	}

	nvmRoot := filepath.Join(userHome, ".nvm", "versions", "node", "v24.18.0")
	nvmBin := filepath.Join(nvmRoot, "bin")
	write(filepath.Join(nvmBin, "node"), "#!/bin/sh\nexec /bin/sh \"$@\"\n", 0o755)
	codexPkg := filepath.Join(nvmRoot, "lib", "node_modules", "@openai", "codex", "bin", "codex.js")
	codexNative := filepath.Join(nvmRoot, "lib", "node_modules", "@openai", "codex-darwin-arm64", "vendor", "codex-native")
	write(codexNative, "native-payload-ok", 0o600)
	write(codexPkg, `#!/usr/bin/env node
set -eu
for hidden in "$1" "$2" "$3" "$4"; do
  if [ -e "$hidden" ] || [ -f "$hidden" ]; then
    echo "leaked metadata: $hidden"
    exit 51
  fi
done
pwd >/dev/null
cat "$5"
`, 0o755)
	codexBin := filepath.Join(nvmBin, "codex")
	if err := os.Symlink(codexPkg, codexBin); err != nil {
		t.Fatal(err)
	}

	t.Setenv("PATH", strings.Join([]string{shimDir, filepath.Join(userHome, ".local", "bin"), nvmBin, "/usr/bin", "/bin"}, string(os.PathListSeparator)))

	drv := NewDefaultDriver()
	p1, err := drv.Prepare(t.Context(), ExecSpec{
		SessionID:       "sess-home-codex",
		ProfileID:       "default",
		WorkDir:         workspace,
		ReadOnlyWorkDir: true,
		Binary:          codexBin,
		Args:            []string{miseConfig, npmrc, toolVersions, sshKey, codexNative},
		Layout:          layout,
		UserHome:        userHome,
	})
	if err != nil {
		t.Fatalf("Prepare codex: %v", err)
	}
	defer p1.Cleanup()
	out1, err := p1.Cmd.CombinedOutput()
	if err != nil || string(out1) != "native-payload-ok" {
		t.Fatalf("expected shebang codex inside UserHome workspace to succeed without touching mise shim, err=%v out=%q", err, string(out1))
	}

	p2, err := drv.Prepare(t.Context(), ExecSpec{
		SessionID:       "sess-home-shim",
		ProfileID:       "default",
		WorkDir:         workspace,
		ReadOnlyWorkDir: true,
		Binary:          shimNode,
		Layout:          layout,
		UserHome:        userHome,
	})
	if err != nil {
		t.Fatalf("Prepare mise shim: %v", err)
	}
	defer p2.Cleanup()
	out2, err := p2.Cmd.CombinedOutput()
	if err != nil || string(out2) != "mise-shim-clean" {
		t.Fatalf("expected upward-walking mise shim inside UserHome workspace to see hidden dotfiles as non-existent, err=%v out=%q", err, string(out2))
	}
}
