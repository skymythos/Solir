package sandbox

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

var (
	ErrPTYWriteDenied           = errors.New("agent pty stdin write denied by policy")
	ErrPTYWriteNonSandboxed     = errors.New("non-sandboxed pty profile")
	ErrPTYWriteNULBytes         = errors.New("nul byte in stdin payload")
	ErrPTYWriteApprovalRequired = errors.New("interactive approval required for pty stdin write")

	blockedPTYStdinPatterns = []struct {
		name string
		re   *regexp.Regexp
	}{
		{name: "recursive_force_rm", re: regexp.MustCompile(`(?i)\brm\s+(-[a-z]*r[a-z]*f[a-z]*|-[a-z]*f[a-z]*r[a-z]*|-r\s+-f|-f\s+-r|--recursive\s+--force|--force\s+--recursive)\b`)},
		{name: "sudo_elevation", re: regexp.MustCompile(`(?i)(^|[;&|(\n` + "`" + `])\s*sudo(\s|$)`)},
		{name: "piped_remote_shell", re: regexp.MustCompile(`(?i)\b(curl|wget)\b[^|\n]*\|\s*(sh|bash|zsh|dash)\b`)},
		{name: "world_writable_chmod", re: regexp.MustCompile(`(?i)\bchmod\s+(-[a-zA-Z]+\s+)*(0?777|a\+rwx)\b`)},
		{name: "device_redirection", re: regexp.MustCompile(`(?i)>\s*/dev/`)},
		{name: "ssh_escape", re: regexp.MustCompile(`(?i)(^|[;&|(\n` + "`" + `])\s*ssh(\s|$)`)},
		{name: "macos_keychain_dump", re: regexp.MustCompile(`(?i)\bsecurity\s+(find-generic-password|find-internet-password|dump-keychain)\b`)},
	}
)

type WriteStdinPolicyFunc func(session PtySessionInfo, data []byte) error
type WriteStdinContextPolicyFunc func(ctx context.Context, session PtySessionInfo, data []byte) error

func DefaultAgentWriteStdinPolicy(session PtySessionInfo, data []byte) error {
	if session.Profile != PtyProfileSandboxed {
		return fmt.Errorf("%w: %w: %q", ErrPTYWriteDenied, ErrPTYWriteNonSandboxed, session.Profile)
	}
	if bytes.IndexByte(data, 0) >= 0 {
		return fmt.Errorf("%w: %w", ErrPTYWriteDenied, ErrPTYWriteNULBytes)
	}
	if !session.SandboxAutoAllow {
		return fmt.Errorf("%w: sandbox auto-allow disabled for session %s", ErrPTYWriteDenied, session.SessionID)
	}
	normalized := normalizePTYStdinForCheck(string(data))
	for _, pat := range blockedPTYStdinPatterns {
		if pat.re.MatchString(normalized) {
			return fmt.Errorf("%w: blocked destructive pattern %s", ErrPTYWriteDenied, pat.name)
		}
	}
	return nil
}

func DenyAllWriteStdinPolicy(session PtySessionInfo, _ []byte) error {
	return fmt.Errorf("%w: writes blocked for session %s", ErrPTYWriteDenied, session.SessionID)
}

func normalizePTYStdinForCheck(raw string) string {
	replaced := strings.ReplaceAll(raw, "\r\n", "\n")
	replaced = strings.ReplaceAll(replaced, "\r", "\n")
	replaced = strings.ReplaceAll(replaced, "\t", " ")
	return replaced
}
