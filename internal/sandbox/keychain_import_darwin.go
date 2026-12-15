//go:build darwin

package sandbox

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type keychainItemSpec struct {
	Service string
	Account string
	Label   string
}

func keychainItemsForTool(toolID string) []keychainItemSpec {
	switch strings.ToLower(strings.TrimSpace(toolID)) {
	case "agy":
		return []keychainItemSpec{
			{Service: "gemini", Account: "antigravity", Label: "keychain:gemini/antigravity"},
		}
	case "claude":
		return []keychainItemSpec{
			{Service: "Claude Code-credentials", Account: "", Label: "keychain:Claude Code-credentials"},
		}
	default:
		return nil
	}
}

func hasKeychainAuthForTool(toolID string) bool {
	return len(keychainItemsForTool(toolID)) > 0
}

func hasIsolatedKeychainAuth(profileHome, toolID string) bool {
	specs := keychainItemsForTool(toolID)
	if len(specs) == 0 {
		return false
	}
	dstKC := filepath.Join(profileHome, "Library", "Keychains", "login.keychain-db")
	info, err := os.Stat(dstKC)
	if err != nil || info.IsDir() {
		return false
	}
	if _, err := os.Stat("/usr/bin/security"); err != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for _, spec := range specs {
		if hasIsolatedKeychainItem(ctx, profileHome, dstKC, spec.Service, spec.Account) {
			return true
		}
	}
	return false
}

func hasIsolatedKeychainItem(ctx context.Context, profileHome, dstKC, service, account string) bool {
	args := []string{"find-generic-password", "-s", service}
	if account != "" {
		args = append(args, "-a", account)
	}
	args = append(args, dstKC)
	cmd := exec.CommandContext(ctx, "/usr/bin/security", args...)
	cmd.Env = withReplacedEnv(os.Environ(), "HOME", profileHome)
	return cmd.Run() == nil
}

func importHostKeychainAuth(userHome, profileHome, toolID string) ([]string, error) {
	specs := keychainItemsForTool(toolID)
	if len(specs) == 0 {
		return nil, nil
	}
	if _, err := os.Stat("/usr/bin/security"); err != nil {
		return nil, nil
	}
	hostKC := resolveHostKeychainPath(userHome)
	if hostKC == "" {
		return nil, nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	ensureIsolatedKeychain(ctx, profileHome)
	dstKC := filepath.Join(profileHome, "Library", "Keychains", "login.keychain-db")
	if _, err := os.Stat(dstKC); err != nil {
		return nil, fmt.Errorf("sandbox keychain unavailable: %w", err)
	}

	copied := make([]string, 0, len(specs))
	for _, spec := range specs {
		acct, secretHex, found, err := readKeychainItemHex(ctx, userHome, hostKC, spec.Service, spec.Account)
		if err != nil {
			return copied, err
		}
		if !found {
			continue
		}
		if err := writeKeychainItemHex(ctx, profileHome, dstKC, spec.Service, acct, secretHex); err != nil {
			return copied, err
		}
		copied = append(copied, spec.Label)
	}
	return copied, nil
}

func resolveHostKeychainPath(userHome string) string {
	for _, name := range []string{"login.keychain-db", "login.keychain"} {
		cand := filepath.Join(userHome, "Library", "Keychains", name)
		if info, err := os.Stat(cand); err == nil && !info.IsDir() {
			return cand
		}
	}
	return ""
}

func readKeychainItemHex(ctx context.Context, userHome, hostKC, service, account string) (string, string, bool, error) {
	args := []string{"find-generic-password", "-s", service}
	if account != "" {
		args = append(args, "-a", account)
	}
	args = append(args, "-g", hostKC)

	cmd := exec.CommandContext(ctx, "/usr/bin/security", args...)
	cmd.Env = withReplacedEnv(os.Environ(), "HOME", userHome)
	outBytes, err := cmd.CombinedOutput()
	out := string(outBytes)
	if err != nil {
		if strings.Contains(strings.ToLower(out), "could not be found") {
			return "", "", false, nil
		}
		return "", "", false, fmt.Errorf("read keychain %s: %w (%s)", service, err, strings.TrimSpace(out))
	}

	secretHex, ok := parseSecurityPasswordHex(out)
	if !ok {
		return "", "", false, fmt.Errorf("parse keychain password for %s failed", service)
	}
	acct := account
	if acct == "" {
		acct = parseKeychainAccount(out)
	}
	if acct == "" {
		acct = strings.TrimSpace(os.Getenv("USER"))
	}
	if acct == "" {
		acct = "default"
	}
	return acct, secretHex, true, nil
}

func writeKeychainItemHex(ctx context.Context, profileHome, dstKC, service, account, secretHex string) error {
	deleteCmd := exec.CommandContext(ctx, "/usr/bin/security", "delete-generic-password", "-s", service, "-a", account, dstKC)
	deleteCmd.Env = withReplacedEnv(os.Environ(), "HOME", profileHome)
	if delOut, delErr := deleteCmd.CombinedOutput(); delErr != nil {
		if !strings.Contains(strings.ToLower(string(delOut)), "could not be found") {
			slog.Debug("delete existing sandbox keychain item skipped", "service", service, "err", delErr)
		}
	}

	script := fmt.Sprintf("add-generic-password -A -s %q -a %q -X %q %q\n", service, account, secretHex, dstKC)
	cmd := exec.CommandContext(ctx, "/usr/bin/security", "-i")
	cmd.Env = withReplacedEnv(os.Environ(), "HOME", profileHome)
	cmd.Stdin = strings.NewReader(script)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("write sandbox keychain %s: %w (%s)", service, err, strings.TrimSpace(string(out)))
	}
	return nil
}

func parseSecurityPasswordHex(out string) (string, bool) {
	for line := range strings.SplitSeq(out, "\n") {
		trimmed := strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		val, ok := strings.CutPrefix(trimmed, "password:")
		if !ok {
			continue
		}
		val = strings.TrimSpace(val)
		if strings.HasPrefix(val, "0x") {
			rawHex, _, _ := strings.Cut(val[2:], " ")
			if rawHex == "" || len(rawHex)%2 != 0 {
				return "", false
			}
			if _, err := hex.DecodeString(rawHex); err != nil {
				return "", false
			}
			return rawHex, true
		}
		if len(val) >= 2 && strings.HasPrefix(val, `"`) && strings.HasSuffix(val, `"`) {
			inner := val[1 : len(val)-1]
			return hex.EncodeToString([]byte(inner)), true
		}
	}
	return "", false
}

func parseKeychainAccount(out string) string {
	for line := range strings.SplitSeq(out, "\n") {
		trimmed := strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		rest, ok := strings.CutPrefix(trimmed, `"acct"<blob>=`)
		if !ok {
			continue
		}
		rest = strings.TrimSpace(rest)
		if len(rest) >= 2 && strings.HasPrefix(rest, `"`) && strings.HasSuffix(rest, `"`) {
			return rest[1 : len(rest)-1]
		}
	}
	return ""
}

// Keep unused-errors check clean if future helpers return errors directly.
var _ = errors.New
