//go:build darwin

package sandbox

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/ebitengine/purego"
)

const minQuotedBytes = 2

type keychainItemSpec struct {
	Service string
	Account string
	Label   string
}

func keychainItemsForTool(toolID string) []keychainItemSpec {
	switch strings.ToLower(strings.TrimSpace(toolID)) {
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
	if err := checkProfileKeychain(profileHome); err != nil {
		return false
	}
	if _, err := os.Stat(dstKC); err != nil {
		return false
	}
	ctx, cancel := keychainProbeBudget.bind(context.Background())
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

func (l *SandboxLayout) CheckProfileKeychain(profileID string) error {
	id, err := validateProfileID(profileID)
	if err != nil {
		return err
	}
	return checkProfileKeychain(l.ProfileHome(id))
}

func checkProfileKeychain(home string) error {
	if err := validateLoginHome(home); err != nil {
		return err
	}
	path := filepath.Join(home, "Library", "Keychains", "login.keychain-db")
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Sys().(*syscall.Stat_t).Nlink != 1 {
		return errors.New("invalid profile keychain file")
	}
	return checkKeychainStatus(path)
}

var errLocked = errors.New("profile keychain locked")

func checkKeychainStatus(path string) (err error) {
	const security = "/System/Library/Frameworks/Security.framework/Security"
	lib, err := purego.Dlopen(security, purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, purego.Dlclose(lib)) }()
	var open func(string, *uintptr) int32
	var status func(uintptr, *uint32) int32
	var release func(uintptr)
	purego.RegisterLibFunc(&open, lib, "SecKeychainOpen")
	purego.RegisterLibFunc(&status, lib, "SecKeychainGetStatus")
	purego.RegisterLibFunc(&release, lib, "CFRelease")
	var keychain uintptr
	if open(path, &keychain) != 0 || keychain == 0 {
		return errors.New("profile keychain unavailable")
	}
	defer release(keychain)
	const unlocked = 1
	var flags uint32
	if status(keychain, &flags) != 0 || flags&unlocked == 0 {
		return errLocked
	}
	return nil
}

func prepareLoginKeychain(ctx context.Context, home string) (string, error) {
	dest := filepath.Join(home, "Library", "Keychains", "login.keychain-db")
	if err := checkProfileKeychain(home); err != nil {
		return "", err
	}
	ensureIsolatedKeychain(ctx, home)
	if _, err := os.Stat(dest); err != nil {
		return "", fmt.Errorf("sandbox keychain unavailable: %w", err)
	}
	return dest, nil
}

func validateLoginHome(home string) error {
	if !filepath.IsAbs(home) {
		return errors.New("invalid profile keychain directory")
	}
	root := filepath.Dir(filepath.Dir(filepath.Dir(home)))
	path := root
	for _, part := range []string{"profiles", filepath.Base(filepath.Dir(home)), filepath.Base(home), "Library", "Keychains"} {
		path = filepath.Join(path, part)
		info, err := os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil || !info.IsDir() {
			return errors.New("invalid profile keychain directory")
		}
	}
	return nil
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
	if err := checkKeychainStatus(hostKC); err != nil {
		return nil, err
	}

	ctx, cancel := keychainImportBudget.bind(context.Background())
	defer cancel()

	if err := validateLoginHome(profileHome); err != nil {
		return nil, err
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
		dstKC, err := prepareLoginKeychain(ctx, profileHome)
		if err != nil {
			return copied, err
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
		return "", "", false, fmt.Errorf("read keychain %s: %w", service, err)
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
	script := fmt.Sprintf("add-generic-password -U -T /usr/bin/security -s %q -a %q -X %q %q\n", service, account, secretHex, dstKC)
	cmd := exec.CommandContext(ctx, "/usr/bin/security", "-i")
	cmd.Env = withReplacedEnv(os.Environ(), "HOME", profileHome)
	cmd.Stdin = strings.NewReader(script)
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("write sandbox keychain %s: %w", service, err)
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
		if len(val) >= minQuotedBytes && strings.HasPrefix(val, `"`) && strings.HasSuffix(val, `"`) {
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
		if len(rest) >= minQuotedBytes && strings.HasPrefix(rest, `"`) && strings.HasSuffix(rest, `"`) {
			return rest[1 : len(rest)-1]
		}
	}
	return ""
}
