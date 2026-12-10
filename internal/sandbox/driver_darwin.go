//go:build darwin

package sandbox

import (
	"context"
	"fmt"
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
	policyPath := filepath.Join(cfgDir, "seatbelt.sb")
	profileText := renderSeatbeltProfile(spec, profileHome, tmpDir)
	if err := os.WriteFile(policyPath, []byte(profileText), 0o600); err != nil {
		return nil, err
	}

	args := append([]string{"-f", policyPath, spec.Binary}, spec.Args...)
	cmd := exec.CommandContext(ctx, "/usr/bin/sandbox-exec", args...)
	if spec.WorkDir != "" {
		cmd.Dir = spec.WorkDir
	}
	cmd.Env = buildSandboxEnv(spec, profileHome, cfgDir, tmpDir)

	return &PreparedCmd{
		Cmd: cmd,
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
	b.WriteString("(allow file-read* file-map-executable (subpath \"/System\") (subpath \"/usr\") (subpath \"/bin\") (subpath \"/sbin\") (subpath \"/Library/Frameworks\") (subpath \"/opt/homebrew\") (subpath \"/private/var/db\"))\n")
	b.WriteString("(allow file-write* (literal \"/dev/null\") (literal \"/dev/tty\"))\n")
	b.WriteString("(allow file-read* file-write* file-ioctl (literal \"/dev/tty\") (regex #\"^/dev/ttys[0-9]+$\"))\n")
	if spec.UserHome != "" {
		writeDenySubpathRule(&b, spec.UserHome)
	}

	writeSubpathRule(&b, "file-read* file-write*", spec.Layout.Root)
	writeSubpathRule(&b, "file-read* file-write*", profileHome)
	writeSubpathRule(&b, "file-read* file-write*", tmpDir)

	if spec.WorkDir != "" {
		writeSubpathRule(&b, "file-read* file-write*", spec.WorkDir)
	}
	for _, g := range spec.Grants {
		if g.Scope == ScopeDeny || g.Path == "" {
			continue
		}
		if g.Access == AccessReadWrite {
			writeSubpathRule(&b, "file-read* file-write*", g.Path)
		} else {
			writeSubpathRule(&b, "file-read*", g.Path)
		}
	}

	// Hard deny protected host paths and third-party host CLI homes (INV-12)
	for _, protected := range ProtectedPathsForHome(spec.UserHome) {
		writeDenySubpathRule(&b, protected)
	}
	if spec.UserHome != "" {
		for _, cliHome := range []string{".claude", ".codex", ".gemini", ".grok"} {
			writeDenySubpathRule(&b, filepath.Join(spec.UserHome, cliHome))
		}
	}

	if spec.AllowDirect {
		b.WriteString("(allow network*)\n")
	} else {
		b.WriteString("(allow network* (local ip \"localhost:*\") (remote ip \"localhost:*\"))\n")
	}
	writeComputerUseSeatbeltRules(&b, spec)
	return b.String()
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
	if spec.ComputerUseSocket == "" || spec.ComputerUseBinary == "" {
		return
	}
	writeLiteralRule(b, "file-read* file-map-executable", spec.ComputerUseBinary)
	writeLiteralRule(b, "file-read* file-write*", spec.ComputerUseSocket)
	writeUnixSocketOutboundRule(b, spec.ComputerUseSocket)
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
