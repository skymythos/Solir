package remote

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
	"unicode"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const (
	maxPortNumber     = 65535
	profileIDAttempts = 8
)

func validateOptionalHostPaths(in *clefpb.SshHostProfile) error {
	if err := validateOptionalSSHToken("identity_path", in.GetIdentityPath(), ""); err != nil {
		return err
	}
	if err := validateKnownHostsPath(in.GetKnownHostsPath()); err != nil {
		return err
	}
	return validateOptionalSSHToken("remote_socket_path", in.GetRemoteSocketPath(), ":")
}

func validateHostID(raw string) (string, error) {
	if raw == "" {
		return "", nil
	}
	if err := validateSSHToken("id", raw); err != nil {
		return "", err
	}
	if strings.ContainsAny(raw, `/\`) || strings.Contains(raw, "..") {
		return "", errors.New("id must not contain path separators or traversal sequences")
	}
	return raw, nil
}

func validateRequiredSSHToken(field, value, forbiddenChars string) error {
	if value == "" {
		return fmt.Errorf("%s is required", field)
	}
	return validateOptionalSSHToken(field, value, forbiddenChars)
}

func validateOptionalSSHToken(field, value, forbiddenChars string) error {
	if value == "" {
		return nil
	}
	if err := validateSSHToken(field, value); err != nil {
		return err
	}
	if forbiddenChars != "" && strings.ContainsAny(value, forbiddenChars) {
		return fmt.Errorf("%s contains forbidden characters", field)
	}
	return nil
}

func validateSSHToken(field, value string) error {
	if strings.HasPrefix(value, "-") {
		return fmt.Errorf("%s must not start with '-'", field)
	}
	for _, r := range value {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return fmt.Errorf("%s must not contain whitespace or control characters", field)
		}
	}
	return nil
}

func validateKnownHostsPath(raw string) error {
	if raw == "" {
		return nil
	}
	if err := validateSSHToken("known_hosts_path", raw); err != nil {
		return err
	}
	if strings.EqualFold(raw, "none") || filepath.Clean(raw) == "/dev/null" {
		return errors.New("known_hosts_path cannot disable host key verification")
	}
	return nil
}

func validateLocalSocketPath(raw string) error {
	if raw == "" {
		return errors.New("local_tunnel_socket is required")
	}
	if err := validateSSHToken("local_tunnel_socket", raw); err != nil {
		return err
	}
	if strings.Contains(raw, ":") {
		return errors.New("local_tunnel_socket must not contain ':'")
	}
	return nil
}

func normalizePort(port int32) (int32, error) {
	if port == 0 {
		return DefaultSSHPort, nil
	}
	if port < 1 || port > maxPortNumber {
		return 0, fmt.Errorf("ssh port %d must be between 1 and 65535", port)
	}
	return port, nil
}

func BuildSSHTunnelArgs(profile *clefpb.SshHostProfile, localSocket string) ([]string, error) {
	valid, err := ValidateHostProfile(profile)
	if err != nil {
		return nil, err
	}
	if localSocket == "" {
		localSocket = valid.GetLocalTunnelSocket()
	}
	if err := validateLocalSocketPath(localSocket); err != nil {
		return nil, err
	}
	knownHosts := valid.GetKnownHostsPath()
	if knownHosts == "" {
		knownHosts, err = defaultKnownHostsPath("", resolveUserHome(""))
		if err != nil {
			return nil, err
		}
	}
	if err := validateKnownHostsPath(knownHosts); err != nil {
		return nil, err
	}
	args := []string{
		"-N",
		"-T",
		"-o", "BatchMode=yes",
		"-o", "ExitOnForwardFailure=yes",
		"-o", "StrictHostKeyChecking=yes",
		"-o", "ServerAliveInterval=15",
		"-o", "ServerAliveCountMax=3",
		"-o", "UserKnownHostsFile=" + knownHosts,
		"-p", strconv.Itoa(int(valid.GetPort())),
		"-L", localSocket + ":" + valid.GetRemoteSocketPath(),
	}
	if valid.GetIdentityPath() != "" {
		args = append(args, "-i", valid.GetIdentityPath())
	}
	if valid.GetFidoResidentAuth() {
		args = append(args, "-o", "SecurityKeyProvider=internal", "-o", "IdentitiesOnly=yes")
	}
	args = append(args, valid.GetUsername()+"@"+valid.GetHost())
	return args, nil
}

func generateHostID(existing map[string]*clefpb.SshHostProfile) (string, error) {
	var raw [6]byte
	for range profileIDAttempts {
		if _, err := rand.Read(raw[:]); err != nil {
			return "", fmt.Errorf("generate ssh host id: %w", err)
		}
		candidate := "ssh-" + hex.EncodeToString(raw[:])
		if _, collision := existing[candidate]; !collision {
			return candidate, nil
		}
	}
	return "", errors.New("unable to allocate unique ssh host id")
}

func sanitizeHostIDSegment(raw string) string {
	var b strings.Builder
	b.Grow(min(len(raw), maxHostIDSegmentLen))
	for _, r := range raw {
		if b.Len() >= maxHostIDSegmentLen {
			break
		}
		if isSafeSegmentRune(r) {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('-')
	}
	if b.Len() == 0 {
		return "host"
	}
	return b.String()
}

func isSafeSegmentRune(r rune) bool {
	isLower := r >= 'a' && r <= 'z'
	isUpper := r >= 'A' && r <= 'Z'
	isDigit := r >= '0' && r <= '9'
	return isLower || isUpper || isDigit || r == '-' || r == '_'
}

func compareHostProfiles(a, b *clefpb.SshHostProfile) int {
	if cmp := strings.Compare(strings.ToLower(a.GetName()), strings.ToLower(b.GetName())); cmp != 0 {
		return cmp
	}
	if cmp := strings.Compare(a.GetName(), b.GetName()); cmp != 0 {
		return cmp
	}
	return strings.Compare(a.GetId(), b.GetId())
}
