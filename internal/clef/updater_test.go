package clef

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cloudflare/circl/sign/mldsa/mldsa87"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func findPQCUpdaterTestBinary() string {
	candidates := []string{
		filepath.Join("..", "..", "bin", "solir-pqc-updater"),
		filepath.Join("..", "..", "target", "release", "solir-pqc-updater"),
		filepath.Join("..", "..", "target", "debug", "solir-pqc-updater"),
	}
	for _, p := range candidates {
		abs, err := filepath.Abs(p)
		if err != nil {
			continue
		}
		info, statErr := os.Stat(abs)
		if statErr == nil && !info.IsDir() && info.Mode().Perm()&0o111 != 0 {
			return abs
		}
	}
	return ""
}

func signUpdateFixture(
	edPriv ed25519.PrivateKey,
	mlPriv *mldsa87.PrivateKey,
	version uint64,
	manifestSeq uint64,
	expiresUnix uint64,
	versionLabel string,
	payload []byte,
) (sandbox.UpdaterManifest, string, string, error) {
	if len(edPriv) != ed25519.PrivateKeySize {
		return sandbox.UpdaterManifest{}, "", "", errors.New("invalid ed25519 private key size")
	}
	edPub, ok := edPriv.Public().(ed25519.PublicKey)
	if !ok || len(edPub) != ed25519.PublicKeySize {
		return sandbox.UpdaterManifest{}, "", "", errors.New("unable to derive ed25519 public key")
	}
	if mlPriv == nil {
		return sandbox.UpdaterManifest{}, "", "", errors.New("ml-dsa-87 private key is required")
	}
	mlPub, ok := mlPriv.Public().(*mldsa87.PublicKey)
	if !ok || mlPub == nil {
		return sandbox.UpdaterManifest{}, "", "", errors.New("unable to derive ml-dsa-87 public key")
	}
	mlPubBytes, err := mlPub.MarshalBinary()
	if err != nil || len(mlPubBytes) != mldsa87.PublicKeySize {
		return sandbox.UpdaterManifest{}, "", "", errors.New("invalid ml-dsa-87 public key")
	}
	shaHex := sandbox.ComputeUpdaterSHA256Hex(payload)
	snapHex := sandbox.ComputeUpdaterSnapshotSHA512(version, manifestSeq, expiresUnix, payload)
	signingMsg := sandbox.CanonicalUpdaterSigningBytes(version, manifestSeq, expiresUnix, shaHex, snapHex)

	edSig := ed25519.Sign(edPriv, signingMsg)
	mlSig := make([]byte, mldsa87.SignatureSize)
	if err := mldsa87.SignTo(mlPriv, signingMsg, []byte(sandbox.UpdaterSigningContext), false, mlSig); err != nil {
		return sandbox.UpdaterManifest{}, "", "", fmt.Errorf("sign ml-dsa-87 update manifest: %w", err)
	}
	edPubHex := hex.EncodeToString(edPub)
	mlPubHex := hex.EncodeToString(mlPubBytes)
	manifest := sandbox.UpdaterManifest{
		Version:           version,
		VersionLabel:      strings.TrimSpace(versionLabel),
		ManifestSeq:       manifestSeq,
		ExpiresUnix:       expiresUnix,
		ExpectedBytes:     uint64(len(payload)),
		SHA256Hex:         shaHex,
		SnapshotSHA512Hex: snapHex,
		Ed25519SigHex:     hex.EncodeToString(edSig),
		MLDSA87SigHex:     hex.EncodeToString(mlSig),
		Ed25519PubHex:     edPubHex,
		MLDSA87PubHex:     mlPubHex,
	}
	return manifest, edPubHex, mlPubHex, nil
}

func makeUpdaterKeys(t *testing.T) (ed25519.PrivateKey, *mldsa87.PrivateKey) {
	t.Helper()
	var edSeed [32]byte
	var mlSeed [32]byte
	for i := range edSeed {
		edSeed[i] = byte(i + 17)
		mlSeed[i] = byte(i + 83)
	}
	edPriv := ed25519.NewKeyFromSeed(edSeed[:])
	_, mlPriv := mldsa87.NewKeyFromSeed(&mlSeed)
	return edPriv, mlPriv
}

func flipFirstHexByte(t *testing.T, rawHex string) string {
	t.Helper()
	buf, err := hex.DecodeString(rawHex)
	if err != nil || len(buf) == 0 {
		t.Fatalf("decode hex failed: %v", err)
	}
	buf[0] ^= 0xff
	return hex.EncodeToString(buf)
}

func futureUnixU64(d time.Duration) uint64 {
	sec := time.Now().UTC().Add(d).Unix()
	if sec <= 0 {
		return 0
	}
	return uint64(sec)
}

func runUpdaterCheckAndStageSuite(t *testing.T, wantVerifier string) {
	t.Helper()
	gw, solirHome, _ := newStageCGateway(t)
	edPriv, mlPriv := makeUpdaterKeys(t)

	payload := []byte("solir-dual-pqc-release-bundle-v0.2.0")
	bundlePath := filepath.Join(t.TempDir(), "release-v2.bin")
	if err := os.WriteFile(bundlePath, payload, 0o600); err != nil {
		t.Fatal(err)
	}

	expires := futureUnixU64(24 * time.Hour)
	manifest, edPubHex, mlPubHex, err := signUpdateFixture(
		edPriv,
		mlPriv,
		2,
		10,
		expires,
		"0.2.0",
		payload,
	)
	if err != nil {
		t.Fatalf("SignUpdaterManifest: %v", err)
	}
	manifest.BundlePath = bundlePath
	manifestJSON, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}

	syncCh, unsub := gw.cfg.Bus.Subscribe()
	t.Cleanup(unsub)

	checkMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_UPDATER_CHECK, &clefpb.UpdaterCheckRequest{
		ManifestJson: string(manifestJSON),
		Channel:      "stable",
	})
	if err != nil {
		t.Fatalf("CLEF_OP_UPDATER_CHECK failed: %v", err)
	}
	checkResp := checkMsg.(*clefpb.UpdaterStatusResponse)
	if !checkResp.GetUpdateAvailable() || !checkResp.GetVerifiedDualPqc() {
		t.Fatalf("expected verified update available, got %+v", checkResp)
	}
	if checkResp.GetLatestVersion() != "0.2.0" || checkResp.GetStatus() != "update_available" {
		t.Fatalf("unexpected check status: %+v", checkResp)
	}
	if !strings.Contains(checkResp.GetDetail(), wantVerifier) {
		t.Fatalf("expected verifier %q in detail %q", wantVerifier, checkResp.GetDetail())
	}

	select {
	case ev := <-syncCh:
		if ev.Topic != int32(clefpb.SyncTopic_SYNC_TOPIC_EXTENSIBILITY) || ev.DeltaOp != int32(clefpb.SyncDeltaOp_SYNC_DELTA_OP_UPDATER_STATE) {
			t.Fatalf("unexpected sync event: topic=%v op=%v", ev.Topic, ev.DeltaOp)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for SYNC_DELTA_OP_UPDATER_STATE")
	}

	stageMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_UPDATER_STAGE, &clefpb.UpdaterStageRequest{
		ManifestJson:   string(manifestJSON),
		BundlePath:     bundlePath,
		Ed25519SigHex:  manifest.Ed25519SigHex,
		MlDsa_87SigHex: manifest.MLDSA87SigHex,
		Ed25519PubHex:  edPubHex,
		MlDsa_87PubHex: mlPubHex,
	})
	if err != nil {
		t.Fatalf("CLEF_OP_UPDATER_STAGE failed: %v", err)
	}
	stageResp := stageMsg.(*clefpb.UpdaterStageResponse)
	if !stageResp.GetStaged() || stageResp.GetVersion() != "0.2.0" {
		t.Fatalf("unexpected stage response: %+v", stageResp)
	}
	if !strings.Contains(stageResp.GetDetail(), wantVerifier) {
		t.Fatalf("expected verifier %q in stage detail %q", wantVerifier, stageResp.GetDetail())
	}
	stagedBundle := filepath.Join(stageResp.GetStageDir(), "v2-seq10", "bundle.bin")
	gotBundle, err := os.ReadFile(stagedBundle)
	if err != nil || !bytes.Equal(gotBundle, payload) {
		t.Fatalf("staged bundle mismatch: err=%v len=%d", err, len(gotBundle))
	}
	if _, err := os.Stat(filepath.Join(stageResp.GetStageDir(), "active_version.txt")); err != nil {
		t.Fatalf("missing active_version.txt: %v", err)
	}
	stateRaw, err := os.ReadFile(filepath.Join(solirHome, "meta", updaterStateFileName))
	if err != nil {
		t.Fatalf("read persisted updater_state.json: %v", err)
	}
	if !strings.Contains(string(stateRaw), `"stagedVersion": "0.2.0"`) {
		t.Fatalf("expected persisted stagedVersion in %s", string(stateRaw))
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_UPDATER_STAGE, &clefpb.UpdaterStageRequest{
		ManifestJson:   string(manifestJSON),
		BundlePath:     bundlePath,
		Ed25519SigHex:  flipFirstHexByte(t, manifest.Ed25519SigHex),
		MlDsa_87SigHex: manifest.MLDSA87SigHex,
		Ed25519PubHex:  edPubHex,
		MlDsa_87PubHex: mlPubHex,
	}); err == nil {
		t.Fatal("expected tampered Ed25519 signature to be rejected")
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_UPDATER_STAGE, &clefpb.UpdaterStageRequest{
		ManifestJson:   string(manifestJSON),
		BundlePath:     bundlePath,
		Ed25519SigHex:  manifest.Ed25519SigHex,
		MlDsa_87SigHex: flipFirstHexByte(t, manifest.MLDSA87SigHex),
		Ed25519PubHex:  edPubHex,
		MlDsa_87PubHex: mlPubHex,
	}); err == nil {
		t.Fatal("expected tampered ML-DSA-87 signature to be rejected")
	}

	rollbackManifest, _, _, err := signUpdateFixture(edPriv, mlPriv, 1, 11, expires, "0.1.0", payload)
	if err != nil {
		t.Fatal(err)
	}
	rollbackJSON, err := json.Marshal(rollbackManifest)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_UPDATER_CHECK, &clefpb.UpdaterCheckRequest{
		ManifestJson: string(rollbackJSON),
	}); err == nil {
		t.Fatal("expected rollback version manifest to be rejected")
	}

	expiredManifest, _, _, err := signUpdateFixture(edPriv, mlPriv, 3, 12, 1000, "0.3.0", payload)
	if err != nil {
		t.Fatal(err)
	}
	expiredJSON, err := json.Marshal(expiredManifest)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_UPDATER_CHECK, &clefpb.UpdaterCheckRequest{
		ManifestJson: string(expiredJSON),
	}); err == nil {
		t.Fatal("expected expired manifest to be rejected")
	}
}

func TestUpdaterCheckAndStageRealDualPQC(t *testing.T) {
	t.Run("go_fips204_fallback", func(t *testing.T) {
		t.Setenv(sandbox.EnvPQCUpdaterBin, "/nonexistent/solir-pqc-updater")
		runUpdaterCheckAndStageSuite(t, sandbox.UpdaterVerifierGo)
	})

	t.Run("rust_pqc_updater_binary", func(t *testing.T) {
		binPath := findPQCUpdaterTestBinary()
		if binPath == "" {
			t.Skip("solir-pqc-updater binary not built; run make build-updater")
		}
		t.Setenv(sandbox.EnvPQCUpdaterBin, binPath)
		runUpdaterCheckAndStageSuite(t, sandbox.UpdaterVerifierRust)
	})
}

func TestUpdaterOpsRejectRemotePairedPeersAndProtectedBundlePaths(t *testing.T) {
	gw, _, userHome := newStageCGateway(t)
	remotePeer := &peerConn{peer: PeerContext{
		Transport:       "iroh-p2p",
		DevicePubKeyHex: strings.Repeat("a", 64),
	}}
	for _, op := range []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_UPDATER_CHECK,
		clefpb.ClefOp_CLEF_OP_UPDATER_STAGE,
	} {
		code, _, _, allowed := AuthorizeOp(remotePeer.peer, op)
		if allowed || code != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
			t.Fatalf("expected remote peer denied for %s, got allowed=%v code=%v", op.String(), allowed, code)
		}
	}

	if _, err := gw.opUpdaterCheck(context.Background(), remotePeer, &clefpb.RpcRequest{
		Op: clefpb.ClefOp_CLEF_OP_UPDATER_CHECK,
	}); err == nil {
		t.Fatal("expected opUpdaterCheck to reject remote iroh-p2p peer")
	}

	if _, err := gw.opUpdaterStage(context.Background(), remotePeer, &clefpb.RpcRequest{
		Op: clefpb.ClefOp_CLEF_OP_UPDATER_STAGE,
	}); err == nil {
		t.Fatal("expected opUpdaterStage to reject remote iroh-p2p peer")
	}

	edPriv, mlPriv := makeUpdaterKeys(t)
	payload := []byte("protected-path-test")
	expires := futureUnixU64(time.Hour)
	manifest, edPubHex, mlPubHex, err := signUpdateFixture(edPriv, mlPriv, 2, 10, expires, "0.2.0", payload)
	if err != nil {
		t.Fatal(err)
	}
	manifestJSON, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_UPDATER_STAGE, &clefpb.UpdaterStageRequest{
		ManifestJson:   string(manifestJSON),
		BundlePath:     filepath.Join(userHome, ".ssh", "id_ed25519"),
		Ed25519SigHex:  manifest.Ed25519SigHex,
		MlDsa_87SigHex: manifest.MLDSA87SigHex,
		Ed25519PubHex:  edPubHex,
		MlDsa_87PubHex: mlPubHex,
	}); err == nil {
		t.Fatal("expected protected bundle path under ~/.ssh to be rejected")
	}
}

func TestUpdaterCheckRemoteManifestFeedAnd404Fallback(t *testing.T) {
	t.Setenv(sandbox.EnvPQCUpdaterBin, "/nonexistent/solir-pqc-updater")
	gw, _, _ := newStageCGateway(t)
	edPriv, mlPriv := makeUpdaterKeys(t)
	payload := []byte("remote-feed-release-v1.1.0")
	bundlePath := filepath.Join(t.TempDir(), "bundle-v11.bin")
	if err := os.WriteFile(bundlePath, payload, 0o600); err != nil {
		t.Fatal(err)
	}
	manifest, _, _, err := signUpdateFixture(edPriv, mlPriv, 2, 20, futureUnixU64(24*time.Hour), "1.1.0", payload)
	if err != nil {
		t.Fatal(err)
	}
	manifest.BundlePath = bundlePath
	manifestJSON, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}

	var serve404 bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if serve404 {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(manifestJSON)
	}))
	defer srv.Close()
	t.Setenv("SOLIR_UPDATE_MANIFEST_URL", srv.URL)

	checkMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_UPDATER_CHECK, &clefpb.UpdaterCheckRequest{Channel: "stable"})
	if err != nil {
		t.Fatalf("remote feed check failed: %v", err)
	}
	checkResp := checkMsg.(*clefpb.UpdaterStatusResponse)
	if checkResp.GetCurrentVersion() != "1.0.0" || !checkResp.GetUpdateAvailable() || !checkResp.GetVerifiedDualPqc() {
		t.Fatalf("unexpected remote feed check response: %+v", checkResp)
	}

	serve404 = true
	gw404, _, _ := newStageCGateway(t)
	msg404, err := invokeDirectOp(t, gw404, clefpb.ClefOp_CLEF_OP_UPDATER_CHECK, &clefpb.UpdaterCheckRequest{Channel: "stable"})
	if err != nil {
		t.Fatalf("404 fallback should succeed gracefully: %v", err)
	}
	resp404 := msg404.(*clefpb.UpdaterStatusResponse)
	if resp404.GetStatus() != "up_to_date" || resp404.GetCurrentVersion() != "1.0.0" {
		t.Fatalf("unexpected 404 fallback response: %+v", resp404)
	}
}
