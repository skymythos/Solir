package auth

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

func TestTrustAuthorityEd25519ApprovalAndReplayProtection(t *testing.T) {
	dir := t.TempDir()
	ta, err := OpenTrustAuthority(dir)
	if err != nil {
		t.Fatalf("OpenTrustAuthority: %v", err)
	}

	devPub, devPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	devPubHex := hex.EncodeToString(devPub)
	if err := ta.RegisterTrustedDeviceKey(devPubHex, "macOS Host"); err != nil {
		t.Fatalf("RegisterTrustedDeviceKey: %v", err)
	}

	nonce, _, err := ta.IssueNonce(time.Minute)
	if err != nil {
		t.Fatalf("IssueNonce: %v", err)
	}
	challenge := "sha256:run-delete-tmp"
	msg := ApprovalSignMessage(challenge, nonce, "once")
	sigHex := hex.EncodeToString(ed25519.Sign(devPriv, msg))

	stamp, err := ta.VerifyAndStampApproval(devPubHex, challenge, nonce, "once", sigHex)
	if err != nil {
		t.Fatalf("VerifyAndStampApproval: %v", err)
	}
	stampBytes, err := hex.DecodeString(stamp)
	if err != nil {
		t.Fatal(err)
	}
	if !ed25519.Verify(ta.pubKey, append([]byte("daemon-stamp|"), msg...), stampBytes) {
		t.Fatalf("daemon stamp failed verification")
	}

	// Replay with same nonce must fail
	if _, err := ta.VerifyAndStampApproval(devPubHex, challenge, nonce, "once", sigHex); err == nil {
		t.Fatalf("expected replayed nonce to fail")
	}

	// Forged signature must fail
	nonce2, _, _ := ta.IssueNonce(time.Minute)
	if _, err := ta.VerifyAndStampApproval(devPubHex, challenge, nonce2, "once", sigHex); err == nil {
		t.Fatalf("expected forged signature to fail")
	}
}

func TestTrustAuthorityNonceExpirySynctest(t *testing.T) {
	dir := t.TempDir()
	ta, err := OpenTrustAuthority(dir)
	if err != nil {
		t.Fatalf("OpenTrustAuthority: %v", err)
	}
	devPub, devPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	devPubHex := hex.EncodeToString(devPub)
	if err := ta.RegisterTrustedDeviceKey(devPubHex, "Synctest Device"); err != nil {
		t.Fatalf("RegisterTrustedDeviceKey: %v", err)
	}

	synctest.Test(t, func(t *testing.T) {
		nonce, _, err := ta.IssueNonce(3 * time.Minute)
		if err != nil {
			t.Fatalf("IssueNonce: %v", err)
		}
		msg := ApprovalSignMessage("sha256:ttl-check", nonce, "once")
		sigHex := hex.EncodeToString(ed25519.Sign(devPriv, msg))

		// Advance synthetic bubble clock strictly past TTL in <1ms real wall-clock.
		time.Sleep(3*time.Minute + time.Second)
		if _, err := ta.VerifyAndStampApproval(devPubHex, "sha256:ttl-check", nonce, "once", sigHex); err == nil {
			t.Fatal("expected expired approval nonce to be rejected")
		}
	})
}

func TestTrustAuthorityConcurrentReplayRace(t *testing.T) {
	ta, err := OpenTrustAuthority(t.TempDir())
	if err != nil {
		t.Fatalf("OpenTrustAuthority: %v", err)
	}
	devPub, devPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	devPubHex := hex.EncodeToString(devPub)
	if err := ta.RegisterTrustedDeviceKey(devPubHex, "Concurrent Device"); err != nil {
		t.Fatalf("RegisterTrustedDeviceKey: %v", err)
	}

	nonce, _, err := ta.IssueNonce(time.Minute)
	if err != nil {
		t.Fatalf("IssueNonce: %v", err)
	}
	challenge := "sha256:race-replay"
	sigHex := hex.EncodeToString(ed25519.Sign(devPriv, ApprovalSignMessage(challenge, nonce, "once")))

	const workers = 32
	start := make(chan struct{})
	var succeeded atomic.Int32
	var wg sync.WaitGroup
	for range workers {
		wg.Go(func() {
			<-start
			if _, vErr := ta.VerifyAndStampApproval(devPubHex, challenge, nonce, "once", sigHex); vErr == nil {
				succeeded.Add(1)
			}
		})
	}
	close(start)
	wg.Wait()

	if got := succeeded.Load(); got != 1 {
		t.Fatalf("expected exactly 1 concurrent approval verification to succeed, got %d", got)
	}
}

func TestTrustAuthorityCorruptedKeyFailsLoudly(t *testing.T) {
	dir := t.TempDir()
	metaDir := filepath.Join(dir, "meta")
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(metaDir, "daemon_ed25519.key"), []byte("not-valid-hex"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenTrustAuthority(dir); err == nil {
		t.Fatal("expected corrupted daemon_ed25519.key to return error instead of silent regeneration")
	}
}

func FuzzApprovalSignMessage(f *testing.F) {
	f.Add("sha256:abc", "nonce-1", "once")
	f.Add("sha256:a|b", "nonce-2", "once")
	f.Add("sha256:abc\n", "nonce-3", "project")
	f.Add("sha256:abc\x00", "nonce-4", "once")

	f.Fuzz(func(t *testing.T, challenge, nonce, scope string) {
		hasForbidden := strings.ContainsAny(challenge+nonce+scope, "|\r\n\x00")
		errA := ValidateSignField(challenge)
		errB := ValidateSignField(nonce)
		errC := ValidateSignField(scope)
		anyErr := errA != nil || errB != nil || errC != nil
		if hasForbidden && !anyErr {
			t.Fatalf("ValidateSignField failed to reject forbidden char in (%q, %q, %q)", challenge, nonce, scope)
		}
		if !hasForbidden && anyErr {
			t.Fatalf("ValidateSignField falsely rejected clean fields (%q, %q, %q)", challenge, nonce, scope)
		}
		msg := ApprovalSignMessage(challenge, nonce, scope)
		if !hasForbidden && strings.Count(string(msg), "|") != 3 {
			t.Fatalf("expected exactly 3 canonical delimiters, got %q", string(msg))
		}
	})
}
