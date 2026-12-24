//go:build darwin

package sandbox

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type darwinSeatbeltDriver struct{}

func newPlatformDriver() Driver {
	return &darwinSeatbeltDriver{}
}

func (d *darwinSeatbeltDriver) Kind() DriverKind {
	return DriverOSNative
}

func (d *darwinSeatbeltDriver) Prepare(ctx context.Context, spec ExecSpec) (*PreparedCmd, error) {
	if spec.Layout == nil {
		return nil, fmt.Errorf("sandbox layout is required")
	}
	profileHome := spec.Layout.ProfileHome(spec.ProfileID)
	if err := os.MkdirAll(profileHome, 0o700); err != nil {
		return nil, err
	}
	cfgDir, tmpDir, _, err := spec.Layout.EnsureSessionDirs(spec.SessionID)
	if err != nil {
		return nil, err
	}
	policy, err := os.CreateTemp(cfgDir, "seatbelt-*.sb")
	if err != nil {
		return nil, err
	}
	policyPath := policy.Name()
	_, writeErr := policy.WriteString(renderSeatbeltProfile(spec, profileHome, tmpDir))
	if err := errors.Join(writeErr, policy.Close()); err != nil {
		return nil, errors.Join(err, os.Remove(policyPath))
	}
	args := append([]string{"-f", policyPath, spec.Binary}, spec.Args...)
	cmd := exec.CommandContext(ctx, "/usr/bin/sandbox-exec", args...)
	if spec.WorkDir != "" {
		cmd.Dir = spec.WorkDir
	}
	cmd.Env = buildSandboxEnv(spec, profileHome, cfgDir, tmpDir)
	preferDeveloperTools(cmd.Env)

	return &PreparedCmd{
		offline: spec.offline,
		Cmd:     cmd,
		Cleanup: func() {
			if err := os.Remove(policyPath); err != nil && !os.IsNotExist(err) {
				fmt.Fprintf(os.Stderr, "sandbox cleanup policy %s: %v\n", policyPath, err)
			}
		},
	}, nil
}

func renderSeatbeltProfile(spec ExecSpec, profileHome, tmpDir string) string {
	var b strings.Builder
	b.WriteString("(version 1)\n")
	b.WriteString("(deny default)\n")
	b.WriteString("(import \"bsd.sb\")\n")
	b.WriteString("(deny file-write*)\n")
	b.WriteString("(deny network*)\n")
	b.WriteString("(allow process* signal sysctl-read mach-lookup file-read-metadata)\n")
	b.WriteString("(allow file-read* file-map-executable (subpath \"/System\") (subpath \"/usr\") (subpath \"/bin\") (subpath \"/sbin\") (subpath \"/Library/Frameworks\") (subpath \"/Library/Developer/CommandLineTools\") (subpath \"/opt/homebrew\") (subpath \"/private/var/db\"))\n")
	b.WriteString("(allow file-read* file-map-executable (regex #\"^/Applications/Xcode((_| |-)[0-9][0-9.]*|-beta)?\\.app/Contents(/|$)\"))\n")
	b.WriteString("(allow file-read* (literal \"/private/etc/hosts\") (literal \"/etc/hosts\") (literal \"/private/etc/resolv.conf\") (literal \"/etc/resolv.conf\") (subpath \"/private/etc/ssl\") (subpath \"/private/etc/ssh\") (subpath \"/Library/Keychains\") (literal \"/Library/Preferences/com.apple.dt.Xcode.plist\"))\n")
	b.WriteString("(allow file-write* (literal \"/dev/null\") (literal \"/dev/tty\"))\n")
	b.WriteString("(allow file-read* file-write* file-ioctl (literal \"/dev/ptmx\") (literal \"/dev/tty\") (regex #\"^/dev/ttys[0-9]+$\"))\n")
	b.WriteString("(allow pseudo-tty)\n")
	if spec.UserHome != "" {
		writeDenySubpathRule(&b, spec.UserHome)
	}
	if !spec.offline {
		writeUserToolchainReadRules(&b, spec.UserHome)
	}
	writeBinaryReadRule(&b, spec.Binary, spec.UserHome)

	writeSubpathRule(&b, "file-read* file-map-executable", spec.Layout.BinDir())
	sessionDir := filepath.Join(spec.Layout.Root, "sessions", sanitizeSegment(spec.SessionID, "default"))
	writeSubpathRule(&b, "file-read*", filepath.Join(sessionDir, "config"))
	writeSubpathRule(&b, "file-read* file-write*", filepath.Join(sessionDir, "artifacts"))
	writeSubpathRule(&b, "file-read* file-write*", profileHome)
	writeSubpathRule(&b, "file-read* file-write*", tmpDir)

	if spec.WorkDir != "" {
		workDirOps := "file-read* file-write*"
		if spec.ReadOnlyWorkDir {
			workDirOps = "file-read*"
		}
		writeSubpathRule(&b, workDirOps, spec.WorkDir)
	}
	writeSeatbeltGrants(&b, spec)

	b.WriteString("(deny file-write* (regex #\"/\\.git(/|$)\"))\n")
	b.WriteString("(deny file-read* file-write* (regex #\"/(\\.env[^/]*|id_ed25519[^/]*|id_rsa[^/]*|[^/]*\\.(pem|key|p12|pfx))$\"))\n")
	// Hard deny protected host paths and third-party host CLI homes (INV-12)
	for _, protected := range ProtectedPathsForHome(spec.UserHome) {
		writeDenySubpathRule(&b, protected)
	}
	if spec.UserHome != "" {
		for _, cliHome := range []string{".claude", ".codex", ".gemini", ".grok", ".qwen", ".dsh"} {
			writeDenySubpathRule(&b, filepath.Join(spec.UserHome, cliHome))
		}
		writeGrokExecutableRule(&b, spec.Binary, spec.UserHome)
	}

	if spec.offline {
		b.WriteString("(deny network*)\n")
		return b.String()
	}
	writeTunnelSocketRule(&b, spec)
	if spec.AllowDirect {
		b.WriteString("(allow network*)\n")
	} else {
		b.WriteString("(allow network* (local ip \"localhost:*\") (remote ip \"localhost:*\"))\n")
		b.WriteString("(allow network-outbound (literal \"/private/var/run/mDNSResponder\"))\n")
	}
	writeComputerUseSeatbeltRules(&b, spec)
	writeCoordinatorSeatbeltRules(&b, spec)
	return b.String()
}

func ensureIsolatedKeychain(ctx context.Context, profileHome string) {
	kcPath := filepath.Join(profileHome, "Library", "Keychains", "login.keychain-db")
	if _, err := os.Stat(kcPath); err == nil {
		return
	}
	if _, err := os.Stat("/usr/bin/security"); err != nil {
		return
	}
	if err := os.MkdirAll(filepath.Dir(kcPath), 0o700); err != nil {
		fmt.Fprintf(os.Stderr, "sandbox create keychain dir %s: %v\n", filepath.Dir(kcPath), err)
		return
	}
	kcCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	env := withReplacedEnv(os.Environ(), "HOME", profileHome)
	commands := [][]string{
		{"-i"},
		{"set-keychain-settings", kcPath},
	}
	for _, args := range commands {
		cmd := exec.CommandContext(kcCtx, "/usr/bin/security", args...)
		cmd.Env = env
		if args[0] == "-i" {
			cmd.Stdin = strings.NewReader(fmt.Sprintf("create-keychain -p %q %q\n", rand.Text(), kcPath))
		}
		if _, err := cmd.CombinedOutput(); err != nil {
			fmt.Fprintf(os.Stderr, "sandbox security %s: %v\n", args[0], err)
			return
		}
	}
}

func preferDeveloperTools(env []string) {
	for i, entry := range env {
		path, ok := strings.CutPrefix(entry, "PATH=")
		if !ok {
			continue
		}
		const tools = "/Library/Developer/CommandLineTools/usr/bin:/Applications/Xcode.app/Contents/Developer/usr/bin"
		expanded := strings.Replace(":"+path+":", ":/usr/bin:", ":"+tools+":/usr/bin:", 1)
		env[i] = "PATH=" + expanded[1:len(expanded)-1]
		return
	}
}

func withReplacedEnv(base []string, key, val string) []string {
	prefix := key + "="
	out := make([]string, 0, len(base)+1)
	for _, entry := range base {
		if strings.HasPrefix(entry, prefix) {
			continue
		}
		out = append(out, entry)
	}
	return append(out, prefix+val)
}

var darwinUserToolchainRelDirs = []string{
	".local/bin",
	".local/share/uv",
	".local/share/mise",
	".local/share/fnm",
	".nvm",
	".fnm",
	".volta",
	".bun",
	".pyenv",
	".rustup",
	".cargo/bin",
	".asdf",
	".rbenv",
	".sdkman",
}

func writeUserToolchainReadRules(b *strings.Builder, userHome string) {
	if strings.TrimSpace(userHome) == "" {
		return
	}
	for _, rel := range darwinUserToolchainRelDirs {
		candidate := filepath.Join(userHome, rel)
		if ValidateGrantPath(candidate, userHome) != nil {
			continue
		}
		if _, err := os.Stat(candidate); err != nil {
			continue
		}
		writeSubpathRule(b, "file-read* file-map-executable", candidate)
	}
}

func writeGrokExecutableRule(b *strings.Builder, binary, home string) {
	if binary != filepath.Join(home, ".grok", "bin", "grok") {
		return
	}
	resolved, err := filepath.EvalSymlinks(binary)
	if err != nil {
		return
	}
	root := filepath.Join(resolveWithExistingAncestor(home), ".grok")
	switch resolved {
	case filepath.Join(root, "bin", "grok"), filepath.Join(root, "downloads", "grok-macos-aarch64"), filepath.Join(root, "downloads", "grok-macos-x86_64"):
		for _, path := range []string{binary, resolved} {
			if escaped, ok := escapeSBPLString(path); ok {
				fmt.Fprintf(b, "(allow file-read* file-map-executable (literal \"%s\"))\n", escaped)
			}
		}
	}
}

func writeBinaryReadRule(b *strings.Builder, binaryPath, userHome string) {
	if binaryPath == "" {
		return
	}
	cleanBin := filepath.Clean(binaryPath)
	if userHome != "" && ValidateGrantPath(cleanBin, userHome) != nil {
		return
	}
	writeLiteralRule(b, "file-read* file-map-executable", cleanBin)
	if bundleRoot := resolveCompanionBundleRoot(cleanBin); bundleRoot != "" {
		if userHome == "" || ValidateGrantPath(bundleRoot, userHome) == nil {
			writeSubpathRule(b, "file-read* file-map-executable", bundleRoot)
		}
	}
}

func resolveCompanionBundleRoot(cleanBin string) string {
	dir := filepath.Dir(cleanBin)
	if strings.HasSuffix(dir, "/Contents/Resources/codex-cli/bin") {
		return filepath.Dir(dir)
	}
	if strings.HasSuffix(dir, "/Contents/Resources/codex-cli") {
		return dir
	}
	if filepath.Base(dir) != "bin" {
		return ""
	}
	var pkg string
	switch filepath.Base(cleanBin) {
	case "qwen":
		pkg = "@qwen-code/qwen-code"
	case "dsh":
		pkg = "@deepseek-ai/dsh"
	default:
		return ""
	}
	root := filepath.Join(resolveWithExistingAncestor(filepath.Dir(dir)), "lib", "node_modules", pkg)
	resolved, err := filepath.EvalSymlinks(cleanBin)
	if err != nil || !strings.HasPrefix(resolved, root+string(filepath.Separator)) {
		return ""
	}
	return root
}

func writeSubpathRule(b *strings.Builder, ops, rawPath string) {
	resolved := resolveWithExistingAncestor(filepath.Clean(rawPath))
	if escaped, ok := escapeSBPLString(resolved); ok {
		fmt.Fprintf(b, "(allow %s (subpath \"%s\"))\n", ops, escaped)
	}
	clean := filepath.Clean(rawPath)
	if clean != resolved {
		if escClean, ok := escapeSBPLString(clean); ok {
			fmt.Fprintf(b, "(allow %s (subpath \"%s\"))\n", ops, escClean)
		}
	}
}

func writeDenySubpathRule(b *strings.Builder, rawPath string) {
	clean := filepath.Clean(rawPath)
	if escaped, ok := escapeSBPLString(clean); ok {
		fmt.Fprintf(b, "(deny file-read* file-write* (subpath \"%s\"))\n", escaped)
	}
	resolved := resolveWithExistingAncestor(clean)
	if resolved != clean {
		if escRes, ok := escapeSBPLString(resolved); ok {
			fmt.Fprintf(b, "(deny file-read* file-write* (subpath \"%s\"))\n", escRes)
		}
	}
}

func writeComputerUseSeatbeltRules(b *strings.Builder, spec ExecSpec) {
	writeHostSocketBridgeRules(b, spec.ComputerUseSocket, spec.ComputerUseBinary)
}

func writeCoordinatorSeatbeltRules(b *strings.Builder, spec ExecSpec) {
	writeHostSocketBridgeRules(b, spec.CoordinatorSocket, spec.CoordinatorBinary)
}

func writeHostSocketBridgeRules(b *strings.Builder, sockPath, binPath string) {
	if sockPath == "" || binPath == "" {
		return
	}
	writeLiteralRule(b, "file-read* file-map-executable", binPath)
	writeLiteralRule(b, "file-read* file-write*", sockPath)
	writeUnixSocketOutboundRule(b, sockPath)
}

func writeLiteralRule(b *strings.Builder, ops, rawPath string) {
	clean := filepath.Clean(rawPath)
	if escaped, ok := escapeSBPLString(clean); ok {
		fmt.Fprintf(b, "(allow %s (literal \"%s\"))\n", ops, escaped)
	}
	resolved := resolveWithExistingAncestor(clean)
	if resolved != clean {
		if escRes, ok := escapeSBPLString(resolved); ok {
			fmt.Fprintf(b, "(allow %s (literal \"%s\"))\n", ops, escRes)
		}
	}
}

func writeUnixSocketOutboundRule(b *strings.Builder, rawPath string) {
	clean := filepath.Clean(rawPath)
	if escaped, ok := escapeSBPLString(clean); ok {
		fmt.Fprintf(b, "(allow network-outbound (local unix-socket (literal \"%s\")))\n", escaped)
	}
	resolved := resolveWithExistingAncestor(clean)
	if resolved != clean {
		if escRes, ok := escapeSBPLString(resolved); ok {
			fmt.Fprintf(b, "(allow network-outbound (local unix-socket (literal \"%s\")))\n", escRes)
		}
	}
}

func escapeSBPLString(raw string) (string, bool) {
	if raw == "" || strings.ContainsAny(raw, "\x00\r\n") {
		return "", false
	}
	escaped := strings.ReplaceAll(raw, `\`, `\\`)
	escaped = strings.ReplaceAll(escaped, `"`, `\"`)
	return escaped, true
}

func writeTunnelSocketRule(b *strings.Builder, spec ExecSpec) {
	if spec.AllowDirect && spec.TunnelSocket != "" {
		dir, err := filepath.EvalSymlinks(filepath.Dir(spec.TunnelSocket))
		if err == nil {
			writeLiteralRule(b, "file-read* file-write*", filepath.Join(dir, filepath.Base(spec.TunnelSocket)))
		}
	}
}

func writeSeatbeltGrants(b *strings.Builder, spec ExecSpec) {
	for _, g := range spec.Grants {
		if g.Scope == ScopeDeny || g.Path == "" || g.ProjectID != "" {
			continue
		}
		ops := "file-read*"
		if spec.offline {
			ops += " file-map-executable"
		}
		writeSubpathRule(b, ops, g.Path)
	}
}
