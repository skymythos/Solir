package auth

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const defaultNonceLifetime = 5 * time.Minute

// TrustAuthority holds the daemon's persistent Ed25519 signing key,
// registered device public keys, and single-use approval nonce tracking (INV-09).
type TrustAuthority struct {
	mu          sync.RWMutex
	keyPath     string
	privKey     ed25519.PrivateKey
	pubKey      ed25519.PublicKey
	trustedKeys map[string]string // pubKeyHex -> deviceLabel
	nonces      map[string]time.Time
}

// OpenTrustAuthority loads or generates `<home>/meta/daemon_ed25519.key` (0600).
func OpenTrustAuthority(homeDir string) (*TrustAuthority, error) {
	metaDir := filepath.Join(homeDir, "meta")
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		return nil, fmt.Errorf("create trust meta dir: %w", err)
	}
	keyPath := filepath.Join(metaDir, "daemon_ed25519.key")
	priv, pub, err := loadOrCreateEd25519Key(keyPath)
	if err != nil {
		return nil, err
	}
	return &TrustAuthority{
		keyPath:     keyPath,
		privKey:     priv,
		pubKey:      pub,
		trustedKeys: make(map[string]string),
		nonces:      make(map[string]time.Time),
	}, nil
}

func loadOrCreateEd25519Key(path string) (ed25519.PrivateKey, ed25519.PublicKey, error) {
	raw, err := os.ReadFile(path)
	if err == nil {
		decoded, decErr := hex.DecodeString(strings.TrimSpace(string(raw)))
		if decErr != nil || len(decoded) != ed25519.PrivateKeySize {
			return nil, nil, fmt.Errorf("corrupted daemon ed25519 key at %s", path)
		}
		priv := ed25519.PrivateKey(decoded)
		pub, ok := priv.Public().(ed25519.PublicKey)
		if !ok {
			return nil, nil, errors.New("unexpected ed25519 public key type")
		}
		return priv, pub, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, nil, fmt.Errorf("read daemon ed25519 key: %w", err)
	}
	return generateAndPersistEd25519Key(path)
}

func generateAndPersistEd25519Key(path string) (ed25519.PrivateKey, ed25519.PublicKey, error) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, nil, fmt.Errorf("generate daemon ed25519 key: %w", err)
	}
	tmpFile, err := os.CreateTemp(filepath.Dir(path), "daemon_ed25519.*.tmp")
	if err != nil {
		return nil, nil, err
	}
	tmpPath := tmpFile.Name()
	committed := false
	defer func() {
		if !committed {
			_ = tmpFile.Close()
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmpFile.Chmod(0o600); err != nil {
		return nil, nil, err
	}
	if _, err := tmpFile.WriteString(hex.EncodeToString(priv)); err != nil {
		return nil, nil, err
	}
	if err := tmpFile.Close(); err != nil {
		return nil, nil, err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return nil, nil, err
	}
	committed = true
	return priv, pub, nil
}

// DaemonPublicKeyHex returns the daemon's Ed25519 public key as lowercase hex.
func (t *TrustAuthority) DaemonPublicKeyHex() string {
	return hex.EncodeToString(t.pubKey)
}

// RegisterTrustedDeviceKey registers an Ed25519 device public key (from stdin handshake or pairing).
func (t *TrustAuthority) RegisterTrustedDeviceKey(pubKeyHex, label string) error {
	clean := strings.ToLower(strings.TrimSpace(pubKeyHex))
	raw, err := hex.DecodeString(clean)
	if err != nil || len(raw) != ed25519.PublicKeySize {
		return errors.New("invalid ed25519 public key hex")
	}
	t.mu.Lock()
	t.trustedKeys[clean] = fallbackString(label, "Trusted Device")
	t.mu.Unlock()
	return nil
}

const maxLiveNonces = 4096

// IssueNonce creates a single-use approval nonce valid for ttl.
func (t *TrustAuthority) IssueNonce(ttl time.Duration) (string, time.Time, error) {
	if ttl <= 0 {
		ttl = defaultNonceLifetime
	}
	n, err := randomHex(16)
	if err != nil {
		return "", time.Time{}, err
	}
	now := time.Now().UTC()
	exp := now.Add(ttl)
	t.mu.Lock()
	t.pruneExpiredNoncesLocked(now)
	if len(t.nonces) >= maxLiveNonces {
		t.mu.Unlock()
		return "", time.Time{}, errors.New("approval nonce pool exhausted")
	}
	t.nonces[n] = exp
	t.mu.Unlock()
	return n, exp, nil
}

// ValidateSignField rejects delimiter or control characters that could cause canonical message collisions.
func ValidateSignField(field string) error {
	if strings.ContainsAny(field, "|\r\n\x00") {
		return errors.New("approval sign field contains forbidden delimiter or control character")
	}
	return nil
}

// ApprovalSignMessage builds the canonical byte message signed by device & daemon Ed25519 keys.
func ApprovalSignMessage(challengeHash, nonce, grantScope string) []byte {
	return fmt.Appendf(nil, "solir.clef.approval.v1|%s|%s|%s",
		strings.TrimSpace(challengeHash),
		strings.TrimSpace(nonce),
		strings.ToLower(strings.TrimSpace(grantScope)),
	)
}

// VerifyAndStampApproval verifies a single-use nonce + registered device Ed25519 signature,
// then counter-signs an authoritative ServerApprovedStamp with the daemon private key (INV-09).
func (t *TrustAuthority) VerifyAndStampApproval(
	pubKeyHex, challengeHash, nonce, grantScope, sigHex string,
) (string, error) {
	for _, f := range []string{challengeHash, nonce, grantScope} {
		if err := ValidateSignField(f); err != nil {
			return "", err
		}
	}
	cleanPub := strings.ToLower(strings.TrimSpace(pubKeyHex))
	pubBytes, err := hex.DecodeString(cleanPub)
	if err != nil || len(pubBytes) != ed25519.PublicKeySize {
		return "", errors.New("invalid device public key")
	}
	sigBytes, err := hex.DecodeString(strings.TrimSpace(sigHex))
	if err != nil || len(sigBytes) != ed25519.SignatureSize {
		return "", errors.New("invalid ed25519 signature")
	}

	if err := t.consumeValidNonceAndCheckKey(cleanPub, nonce); err != nil {
		return "", err
	}

	msg := ApprovalSignMessage(challengeHash, nonce, grantScope)
	if !ed25519.Verify(ed25519.PublicKey(pubBytes), msg, sigBytes) {
		return "", errors.New("device ed25519 signature verification failed")
	}
	stamp := ed25519.Sign(t.privKey, append([]byte("daemon-stamp|"), msg...))
	return hex.EncodeToString(stamp), nil
}

func (t *TrustAuthority) consumeValidNonceAndCheckKey(cleanPub, nonce string) error {
	now := time.Now().UTC()
	t.mu.Lock()
	defer t.mu.Unlock()
	t.pruneExpiredNoncesLocked(now)
	if _, ok := t.trustedKeys[cleanPub]; !ok {
		return errors.New("untrusted device public key")
	}
	exp, ok := t.nonces[nonce]
	if !ok {
		return errors.New("unknown or already-consumed approval nonce")
	}
	delete(t.nonces, nonce)
	if now.After(exp) {
		return errors.New("approval nonce expired")
	}
	return nil
}

func (t *TrustAuthority) pruneExpiredNoncesLocked(now time.Time) {
	for k, exp := range t.nonces {
		if now.After(exp) {
			delete(t.nonces, k)
		}
	}
}
