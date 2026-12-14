package plugins

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cloudflare/circl/sign/mldsa/mldsa87"
)

type crossLangVector struct {
	seedHex   string
	message   string
	pubKeyHex string
	sigHex    string
}

func loadCrossLanguageVector(t *testing.T) crossLangVector {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "fips204_mldsa87_cross_vector.txt"))
	if err != nil {
		t.Fatalf("read cross-language vector: %v", err)
	}
	var vec crossLangVector
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		switch k {
		case "seed_hex":
			vec.seedHex = v
		case "message":
			vec.message = v
		case "pubkey_hex":
			vec.pubKeyHex = v
		case "sig_hex":
			vec.sigHex = v
		}
	}
	if vec.seedHex == "" || vec.message == "" || vec.pubKeyHex == "" || vec.sigHex == "" {
		t.Fatalf("incomplete cross-language vector: %+v", vec)
	}
	return vec
}

func TestFIPS204MLDSA87CrossLanguageVector(t *testing.T) {
	vec := loadCrossLanguageVector(t)
	seedBytes, err := hex.DecodeString(vec.seedHex)
	if err != nil || len(seedBytes) != MLDSA87SeedBytes {
		t.Fatalf("invalid seed_hex len=%d err=%v", len(seedBytes), err)
	}
	var seed [32]byte
	copy(seed[:], seedBytes)

	pk, sk := GenerateDeterministicMLDSA87Key(seed)
	pkBytes, err := pk.MarshalBinary()
	if err != nil {
		t.Fatalf("MarshalBinary: %v", err)
	}
	if hex.EncodeToString(pkBytes) != vec.pubKeyHex {
		t.Fatal("deterministic ML-DSA-87 public key diverged from committed cross-language vector")
	}

	msg := []byte(vec.message)
	sig := make([]byte, MLDSA87SigBytes)
	if err := mldsa87.SignTo(sk, msg, nil, false, sig); err != nil {
		t.Fatalf("mldsa87.SignTo: %v", err)
	}
	if hex.EncodeToString(sig) != vec.sigHex {
		t.Fatal("deterministic ML-DSA-87 signature diverged from committed cross-language vector")
	}

	var parsedPK mldsa87.PublicKey
	if err := parsedPK.UnmarshalBinary(pkBytes); err != nil {
		t.Fatalf("UnmarshalBinary: %v", err)
	}
	if !mldsa87.Verify(&parsedPK, msg, nil, sig) {
		t.Fatal("expected valid FIPS 204 ML-DSA-87 signature to verify")
	}

	for _, flipIdx := range []int{0, len(sig) / 2, len(sig) - 1} {
		tampered := append([]byte(nil), sig...)
		tampered[flipIdx] ^= 0x01
		if mldsa87.Verify(&parsedPK, msg, nil, tampered) {
			t.Fatalf("expected bit-flipped signature at index %d to fail verification", flipIdx)
		}
	}

	tamperedMsg := append([]byte(nil), msg...)
	tamperedMsg[len(tamperedMsg)-1] ^= 0x01
	if mldsa87.Verify(&parsedPK, tamperedMsg, nil, sig) {
		t.Fatal("expected tampered message to fail verification")
	}

	if mldsa87.Verify(&parsedPK, msg, []byte("wrong-ctx"), sig) {
		t.Fatal("expected mismatched context to fail verification")
	}

	otherSeed := seed
	otherSeed[0] ^= 0xff
	otherPK, _ := GenerateDeterministicMLDSA87Key(otherSeed)
	if mldsa87.Verify(otherPK, msg, nil, sig) {
		t.Fatal("expected wrong public key to fail verification")
	}
}

func TestSignLocalBundleRejectsInvalidKeysAndBitFlips(t *testing.T) {
	edSeed := sha256.Sum256([]byte("verifier-test-ed25519"))
	edPriv := ed25519.NewKeyFromSeed(edSeed[:])
	mlSeed := sha256.Sum256([]byte("verifier-test-mldsa87"))
	_, mlPriv := GenerateDeterministicMLDSA87Key(mlSeed)

	manifest := PluginManifest{
		ID:           "acme.pqc-strict",
		Name:         "PQC Strict",
		Version:      "1.0.0",
		Capabilities: []string{"workspace_read"},
	}

	if _, err := SignLocalBundle(nil, mlPriv, manifest); err == nil {
		t.Fatal("expected nil Ed25519 private key to fail")
	}
	if _, err := SignLocalBundle(edPriv, nil, manifest); err == nil {
		t.Fatal("expected nil ML-DSA-87 private key to fail")
	}

	bundle, err := SignLocalBundle(edPriv, mlPriv, manifest)
	if err != nil {
		t.Fatalf("SignLocalBundle: %v", err)
	}
	if _, _, err := VerifyDualSignature(bundle, nil); err != nil {
		t.Fatalf("VerifyDualSignature valid bundle: %v", err)
	}

	sigBytes, err := hex.DecodeString(bundle.MLDSA87SigHex)
	if err != nil {
		t.Fatalf("decode sig: %v", err)
	}
	for _, idx := range []int{0, 1024, len(sigBytes) - 1} {
		mut := append([]byte(nil), sigBytes...)
		mut[idx] ^= 0x80
		bad := bundle
		bad.MLDSA87SigHex = hex.EncodeToString(mut)
		if _, _, err := VerifyDualSignature(bad, nil); err == nil {
			t.Fatalf("expected ML-DSA-87 signature bit flip at byte %d to fail", idx)
		}
	}

	zeroPub := bundle
	zeroPub.MLDSA87PubHex = strings.Repeat("00", MLDSA87PubKeyBytes)
	if _, _, err := VerifyDualSignature(zeroPub, nil); err == nil {
		t.Fatal("expected all-zero ML-DSA-87 public key to fail")
	}

	otherMLSeed := sha256.Sum256([]byte("verifier-test-mldsa87-other"))
	otherMLPK, _ := GenerateDeterministicMLDSA87Key(otherMLSeed)
	otherMLPKBytes, err := otherMLPK.MarshalBinary()
	if err != nil {
		t.Fatalf("otherMLPK.MarshalBinary: %v", err)
	}
	wrongKeyBundle := bundle
	wrongKeyBundle.MLDSA87PubHex = hex.EncodeToString(otherMLPKBytes)
	if _, _, err := VerifyDualSignature(wrongKeyBundle, nil); err == nil {
		t.Fatal("expected wrong ML-DSA-87 public key to fail")
	}
}
