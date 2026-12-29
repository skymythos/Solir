//go:build darwin

package sandbox

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

type darwinSeatbeltDriver struct{}

func newPlatformDriver() Driver {
	return &darwinSeatbeltDriver{}
}

func (d *darwinSeatbeltDriver) Kind() DriverKind {
	return DriverOSNative
}

func (d *darwinSeatbeltDriver) Prepare(ctx context.Context, spec ExecSpec) (*PreparedCmd, error) {
	profileHome, cfgDir, tmpDir, err := prepareSessionDirs(spec)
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

type seatbeltBuilder struct {
	strings.Builder
	metaLiterals map[string]bool
}

func newSeatbeltBuilder() seatbeltBuilder {
	return seatbeltBuilder{metaLiterals: make(map[string]bool)}
}

func renderSeatbeltProfile(spec ExecSpec, profileHome, tmpDir string) string {
	b := newSeatbeltBuilder()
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
		b.denySubpath(spec.UserHome)
	}
	if !spec.offline {
		writeUserToolchainReadRules(&b, spec.UserHome)
	}
	writeBinaryReadRule(&b, spec.Binary, spec.UserHome)

	b.allowSubpath("file-read* file-map-executable", spec.Layout.BinDir())
	sessionDir := filepath.Join(spec.Layout.Root, "sessions", sanitizeSegment(spec.SessionID, "default"))
	b.allowSubpath("file-read*", filepath.Join(sessionDir, "config"))
	b.allowSubpath("file-read* file-write*", filepath.Join(sessionDir, "artifacts"))
	b.allowSubpath("file-read* file-write*", profileHome)
	b.allowSubpath("file-read* file-write*", tmpDir)

	if spec.WorkDir != "" {
		workDirOps := "file-read* file-write*"
		if spec.ReadOnlyWorkDir {
			workDirOps = "file-read*"
		}
		b.allowSubpath(workDirOps, spec.WorkDir)
	}
	writeSeatbeltGrants(&b, spec)

	b.WriteString("(deny file-write* (regex #\"/\\.git(/|$)\"))\n")
	b.WriteString("(deny file-read* file-write* (regex #\"/(\\.env[^/]*|id_ed25519[^/]*|id_rsa[^/]*|[^/]*\\.(pem|key|p12|pfx))$\"))\n")
	for _, protected := range ProtectedPathsForHome(spec.UserHome) {
		b.denySubpath(protected)
	}
	if spec.UserHome != "" {
		for _, cliHome := range []string{".claude", ".codex", ".gemini", ".grok", ".qwen", ".dsh"} {
			b.denySubpath(filepath.Join(spec.UserHome, cliHome))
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
	kcCtx, cancel := keychainSetupBudget.bind(ctx)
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

func writeUserToolchainReadRules(b *seatbeltBuilder, userHome string) {
	if strings.TrimSpace(userHome) == "" {
		return
	}
	for _, rel := range UserToolchainRelDirs {
		candidate := filepath.Join(userHome, rel)
		if ValidateGrantPath(candidate, userHome) != nil {
			continue
		}
		if _, err := os.Stat(candidate); err != nil {
			continue
		}
		b.allowSubpath("file-read* file-map-executable", candidate)
	}
}

func writeGrokExecutableRule(b *seatbeltBuilder, binary, home string) {
	if binary != filepath.Join(home, ".grok", "bin", "grok") {
		return
	}
	resolved, err := filepath.EvalSymlinks(binary)
	if err != nil {
		return
	}
	root := filepath.Join(ResolveWithExistingAncestor(home), ".grok")
	switch resolved {
	case filepath.Join(root, "bin", "grok"), filepath.Join(root, "downloads", "grok-macos-aarch64"), filepath.Join(root, "downloads", "grok-macos-x86_64"):
		b.allowLiteral("file-read* file-map-executable", binary)
		if resolved != filepath.Clean(binary) {
			b.allowLiteral("file-read* file-map-executable", resolved)
		}
	}
}

func writeBinaryReadRule(b *seatbeltBuilder, binaryPath, userHome string) {
	if binaryPath == "" {
		return
	}
	cleanBin := filepath.Clean(binaryPath)
	if userHome != "" && ValidateGrantPath(cleanBin, userHome) != nil {
		return
	}
	b.allowLiteral("file-read* file-map-executable", cleanBin)
	for _, bundleRoot := range resolveCompanionBundleRoots(cleanBin) {
		if userHome == "" || ValidateGrantPath(bundleRoot, userHome) == nil {
			b.allowSubpath("file-read* file-map-executable", bundleRoot)
		}
	}
}

func resolveCompanionBundleRoots(cleanBin string) []string {
	dir := filepath.Dir(cleanBin)
	slashedDir := filepath.ToSlash(dir)
	if strings.HasSuffix(slashedDir, "/Contents/Resources/codex-cli/bin") {
		return []string{filepath.Dir(dir)}
	}
	if strings.HasSuffix(slashedDir, "/Contents/Resources/codex-cli") {
		return []string{dir}
	}
	if strings.Contains(slashedDir, "/Application Support/Claude/claude-code/") {
		return []string{dir}
	}
	if filepath.Base(dir) != "bin" {
		return nil
	}
	return resolveNPMCompanionRoots(cleanBin, dir)
}

func resolveNPMCompanionRoots(cleanBin, binDir string) []string {
	pkgs := npmCompanionPackages(filepath.Base(cleanBin))
	if len(pkgs) == 0 {
		return nil
	}
	modulesRoot := filepath.Join(ResolveWithExistingAncestor(filepath.Dir(binDir)), "lib", "node_modules")
	primaryRoot := filepath.Join(modulesRoot, filepath.FromSlash(pkgs[0]))
	resolved, err := filepath.EvalSymlinks(cleanBin)
	if err != nil || !strings.HasPrefix(resolved, primaryRoot+string(filepath.Separator)) {
		return nil
	}
	roots := []string{primaryRoot}
	for _, extraPkg := range pkgs[1:] {
		extraRoot := filepath.Join(modulesRoot, filepath.FromSlash(extraPkg))
		if isExistingDir(extraRoot) {
			roots = append(roots, extraRoot)
		}
	}
	return roots
}

func npmCompanionPackages(binName string) []string {
	switch binName {
	case "codex":
		return []string{"@openai/codex", "@openai/codex-darwin-arm64", "@openai/codex-darwin-x64"}
	case "claude":
		return []string{"@anthropic-ai/claude-code"}
	case "gemini":
		return []string{"@google/gemini-cli"}
	case "opencode":
		return []string{"opencode-ai", "opencode-darwin-arm64", "opencode-darwin-x64"}
	case "pi":
		return []string{"@mariozechner/pi-coding-agent"}
	case "qwen":
		return []string{"@qwen-code/qwen-code"}
	case "dsh":
		return []string{"@deepseek-ai/dsh"}
	default:
		return nil
	}
}

func (b *seatbeltBuilder) allowSubpath(ops, rawPath string) {
	clean := filepath.Clean(rawPath)
	resolved := ResolveWithExistingAncestor(clean)
	b.writeSubpathEntry(ops, resolved)
	parentResolved := filepath.Join(ResolveWithExistingAncestor(filepath.Dir(clean)), filepath.Base(clean))
	if parentResolved != resolved {
		b.writeSubpathEntry(ops, parentResolved)
	}
	if clean != resolved && clean != parentResolved {
		b.writeSubpathEntry(ops, clean)
	}
}

func (b *seatbeltBuilder) writeSubpathEntry(ops, path string) {
	escaped, ok := escapeSBPLString(path)
	if !ok {
		return
	}
	fmt.Fprintf(&b.Builder, "(allow %s (subpath \"%s\"))\n", ops, escaped)
	if strings.Contains(ops, "file-read*") {
		fmt.Fprintf(&b.Builder, "(allow file-read-metadata (subpath \"%s\"))\n", escaped)
		b.allowAncestorMetadata(path)
	}
}

func (b *seatbeltBuilder) denySubpath(rawPath string) {
	clean := filepath.Clean(rawPath)
	b.writeDenyEntry(clean)
	resolved := ResolveWithExistingAncestor(clean)
	if resolved != clean {
		b.writeDenyEntry(resolved)
	}
}

func (b *seatbeltBuilder) writeDenyEntry(path string) {
	escaped, ok := escapeSBPLString(path)
	if !ok {
		return
	}
	fmt.Fprintf(&b.Builder, "(deny file-read* file-write* (subpath \"%s\"))\n", escaped)
	fmt.Fprintf(&b.Builder, "(deny file-read-metadata (subpath \"%s\"))\n", escaped)
	prefix := path + string(filepath.Separator)
	maps.DeleteFunc(b.metaLiterals, func(k string, _ bool) bool {
		return k == path || strings.HasPrefix(k, prefix)
	})
}

func (b *seatbeltBuilder) allowAncestorMetadata(path string) {
	cur := filepath.Dir(path)
	for cur != "" && cur != "." {
		if !b.metaLiterals[cur] {
			if escaped, ok := escapeSBPLString(cur); ok {
				fmt.Fprintf(&b.Builder, "(allow file-read-metadata (literal \"%s\"))\n", escaped)
				b.metaLiterals[cur] = true
			}
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return
		}
		cur = parent
	}
}

func writeComputerUseSeatbeltRules(b *seatbeltBuilder, spec ExecSpec) {
	writeHostSocketBridgeRules(b, spec.ComputerUseSocket, spec.ComputerUseBinary)
}

func writeCoordinatorSeatbeltRules(b *seatbeltBuilder, spec ExecSpec) {
	writeHostSocketBridgeRules(b, spec.CoordinatorSocket, spec.CoordinatorBinary)
}

func writeHostSocketBridgeRules(b *seatbeltBuilder, sockPath, binPath string) {
	if sockPath == "" || binPath == "" {
		return
	}
	b.allowLiteral("file-read* file-map-executable", binPath)
	b.allowLiteral("file-read* file-write*", sockPath)
	writeUnixSocketOutboundRule(&b.Builder, sockPath)
}

func (b *seatbeltBuilder) allowLiteral(ops, rawPath string) {
	clean := filepath.Clean(rawPath)
	b.writeLiteralEntry(ops, clean)
	parentResolved := filepath.Join(ResolveWithExistingAncestor(filepath.Dir(clean)), filepath.Base(clean))
	if parentResolved != clean {
		b.writeLiteralEntry(ops, parentResolved)
	}
	resolved := ResolveWithExistingAncestor(clean)
	if resolved != clean && resolved != parentResolved {
		b.writeLiteralEntry(ops, resolved)
	}
}

func (b *seatbeltBuilder) writeLiteralEntry(ops, path string) {
	escaped, ok := escapeSBPLString(path)
	if !ok {
		return
	}
	fmt.Fprintf(&b.Builder, "(allow %s (literal \"%s\"))\n", ops, escaped)
	if strings.Contains(ops, "file-read*") {
		fmt.Fprintf(&b.Builder, "(allow file-read-metadata (literal \"%s\"))\n", escaped)
		b.allowAncestorMetadata(path)
	}
}

func writeUnixSocketOutboundRule(b *strings.Builder, rawPath string) {
	clean := filepath.Clean(rawPath)
	if escaped, ok := escapeSBPLString(clean); ok {
		fmt.Fprintf(b, "(allow network-outbound (local unix-socket (literal \"%s\")))\n", escaped)
	}
	resolved := ResolveWithExistingAncestor(clean)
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

func writeTunnelSocketRule(b *seatbeltBuilder, spec ExecSpec) {
	if spec.AllowDirect && spec.TunnelSocket != "" {
		dir, err := filepath.EvalSymlinks(filepath.Dir(spec.TunnelSocket))
		if err == nil {
			b.allowLiteral("file-read* file-write*", filepath.Join(dir, filepath.Base(spec.TunnelSocket)))
		}
	}
}

func writeSeatbeltGrants(b *seatbeltBuilder, spec ExecSpec) {
	for _, g := range spec.Grants {
		if g.Scope == ScopeDeny || g.Path == "" || g.ProjectID != "" {
			continue
		}
		ops := "file-read*"
		if spec.offline {
			ops += " file-map-executable"
		}
		b.allowSubpath(ops, g.Path)
	}
}
