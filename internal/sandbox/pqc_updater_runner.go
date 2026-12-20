package sandbox

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/cloudflare/circl/sign/mldsa/mldsa87"
)

const (
	EnvPQCUpdaterBin      = "SOLIR_PQC_UPDATER_BIN"
	pqcUpdaterBinaryName  = "solir-pqc-updater"
	UpdaterVerifierRust   = "rust-pqc-updater"
	UpdaterVerifierGo     = "go-fips204-fallback"
	UpdaterSigningContext = "solir-tuf-pqc-v1"
	pqcUpdaterExecTimeout = 15 * time.Second
	maxUpdaterFeedBytes   = 1 << 20
	updaterFeedTimeout    = 5 * time.Second
)

func FetchRemoteUpdaterManifest(ctx context.Context, feedURL string) (string, int, error) {
	cleanURL := strings.TrimSpace(feedURL)
	if cleanURL == "" {
		return "", 0, nil
	}
	reqCtx, cancel := context.WithTimeout(ctx, updaterFeedTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, cleanURL, nil)
	if err != nil {
		return "", 0, fmt.Errorf("build updater feed request: %w", err)
	}
	req.Header.Set("Accept", "application/json")
	client := &http.Client{Timeout: updaterFeedTimeout}
	resp, err := client.Do(req)
	if err != nil {
		return "", 0, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return "", resp.StatusCode, fmt.Errorf("updater feed returned HTTP %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxUpdaterFeedBytes+1))
	if err != nil {
		return "", resp.StatusCode, fmt.Errorf("read updater feed body: %w", err)
	}
	if len(raw) > maxUpdaterFeedBytes {
		return "", resp.StatusCode, errors.New("updater feed exceeded 1 MiB limit")
	}
	return strings.TrimSpace(string(raw)), resp.StatusCode, nil
}

type UpdaterManifest struct {
	Version           uint64 `json:"version"`
	VersionLabel      string `json:"versionLabel,omitempty"`
	ManifestSeq       uint64 `json:"manifestSeq"`
	ExpiresUnix       uint64 `json:"expiresUnix"`
	ExpectedBytes     uint64 `json:"expectedBytes"`
	SHA256Hex         string `json:"sha256Hex"`
	SnapshotSHA512Hex string `json:"snapshotSha512Hex"`
	Ed25519SigHex     string `json:"ed25519SigHex,omitempty"`
	MLDSA87SigHex     string `json:"mlDsa87SigHex,omitempty"`
	Ed25519PubHex     string `json:"ed25519PubHex,omitempty"`
	MLDSA87PubHex     string `json:"mlDsa87PubHex,omitempty"`
	PayloadHex        string `json:"payloadHex,omitempty"`
	BundlePath        string `json:"bundlePath,omitempty"`
}

type UpdaterRequest struct {
	Manifest        UpdaterManifest `json:"manifest"`
	PayloadPath     string          `json:"payloadPath,omitempty"`
	PayloadHex      string          `json:"payloadHex,omitempty"`
	CurrentVersion  uint64          `json:"currentVersion"`
	LastManifestSeq uint64          `json:"lastManifestSeq"`
	NowUnix         uint64          `json:"nowUnix"`
	Ed25519PubHex   string          `json:"ed25519PubHex,omitempty"`
	MLDSA87PubHex   string          `json:"mlDsa87PubHex,omitempty"`
	Ed25519SigHex   string          `json:"ed25519SigHex,omitempty"`
	MLDSA87SigHex   string          `json:"mlDsa87SigHex,omitempty"`
	StateDir        string          `json:"stateDir,omitempty"`
}

type UpdaterResult struct {
	OK              bool   `json:"ok"`
	Verifier        string `json:"verifier"`
	VerifiedDualPQC bool   `json:"verifiedDualPqc"`
	Version         uint64 `json:"version"`
	VersionLabel    string `json:"versionLabel,omitempty"`
	ManifestSeq     uint64 `json:"manifestSeq"`
	Staged          bool   `json:"staged"`
	StagedPath      string `json:"stagedPath,omitempty"`
	StageDir        string `json:"stageDir,omitempty"`
	Status          string `json:"status"`
	ErrorCode       string `json:"errorCode,omitempty"`
	Detail          string `json:"detail"`
}

func ResolvePQCUpdaterBinary() string {
	return resolveSidecarBinary(EnvPQCUpdaterBin, pqcUpdaterBinaryName)
}

func ParseUpdaterVersion(raw string) uint64 {
	trimmed := strings.TrimPrefix(strings.TrimSpace(raw), "v")
	if trimmed == "" {
		return 0
	}
	if num, err := strconv.ParseUint(trimmed, 10, 64); err == nil {
		return num
	}
	parts := strings.Split(trimmed, ".")
	if len(parts) != 3 {
		return 0
	}
	major, err1 := strconv.ParseUint(parts[0], 10, 64)
	minor, err2 := strconv.ParseUint(parts[1], 10, 64)
	patch, err3 := strconv.ParseUint(parts[2], 10, 64)
	if err1 != nil || err2 != nil || err3 != nil {
		return 0
	}
	return major*1_000_000 + minor*1_000 + patch
}

func ComputeUpdaterSHA256Hex(payload []byte) string {
	sum := sha256.Sum256(payload)
	return hex.EncodeToString(sum[:])
}

func ComputeUpdaterSnapshotSHA512(version, manifestSeq, expiresUnix uint64, payload []byte) string {
	h := sha512.New()
	h.Write([]byte("solir-snapshot-v1:"))
	var be [8]byte
	binary.BigEndian.PutUint64(be[:], version)
	h.Write(be[:])
	binary.BigEndian.PutUint64(be[:], manifestSeq)
	h.Write(be[:])
	binary.BigEndian.PutUint64(be[:], expiresUnix)
	h.Write(be[:])
	binary.BigEndian.PutUint64(be[:], uint64(len(payload)))
	h.Write(be[:])
	h.Write(payload)
	return hex.EncodeToString(h.Sum(nil))
}

func CanonicalUpdaterSigningBytes(version, manifestSeq, expiresUnix uint64, sha256Hex, snapshotSHA512Hex string) []byte {
	return []byte(fmt.Sprintf(
		"solir-tuf-v1|v=%d|seq=%d|exp=%d|sha256=%s|snap512=%s",
		version,
		manifestSeq,
		expiresUnix,
		strings.ToLower(strings.TrimSpace(sha256Hex)),
		strings.ToLower(strings.TrimSpace(snapshotSHA512Hex)),
	))
}

func SignUpdaterManifest(
	edPriv ed25519.PrivateKey,
	mlPriv *mldsa87.PrivateKey,
	version uint64,
	manifestSeq uint64,
	expiresUnix uint64,
	versionLabel string,
	payload []byte,
) (UpdaterManifest, string, string, error) {
	if len(edPriv) != ed25519.PrivateKeySize {
		return UpdaterManifest{}, "", "", errors.New("invalid ed25519 private key size")
	}
	edPub, ok := edPriv.Public().(ed25519.PublicKey)
	if !ok || len(edPub) != ed25519.PublicKeySize {
		return UpdaterManifest{}, "", "", errors.New("unable to derive ed25519 public key")
	}
	if mlPriv == nil {
		return UpdaterManifest{}, "", "", errors.New("ml-dsa-87 private key is required")
	}
	mlPub, ok := mlPriv.Public().(*mldsa87.PublicKey)
	if !ok || mlPub == nil {
		return UpdaterManifest{}, "", "", errors.New("unable to derive ml-dsa-87 public key")
	}
	mlPubBytes, err := mlPub.MarshalBinary()
	if err != nil || len(mlPubBytes) != mldsa87.PublicKeySize {
		return UpdaterManifest{}, "", "", errors.New("invalid ml-dsa-87 public key")
	}
	shaHex := ComputeUpdaterSHA256Hex(payload)
	snapHex := ComputeUpdaterSnapshotSHA512(version, manifestSeq, expiresUnix, payload)
	signingMsg := CanonicalUpdaterSigningBytes(version, manifestSeq, expiresUnix, shaHex, snapHex)

	edSig := ed25519.Sign(edPriv, signingMsg)
	mlSig := make([]byte, mldsa87.SignatureSize)
	if err := mldsa87.SignTo(mlPriv, signingMsg, []byte(UpdaterSigningContext), false, mlSig); err != nil {
		return UpdaterManifest{}, "", "", fmt.Errorf("sign ml-dsa-87 update manifest: %w", err)
	}
	edPubHex := hex.EncodeToString(edPub)
	mlPubHex := hex.EncodeToString(mlPubBytes)
	manifest := UpdaterManifest{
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

func VerifyPQCUpdate(ctx context.Context, req UpdaterRequest) (UpdaterResult, error) {
	if req.NowUnix == 0 {
		req.NowUnix = currentUnixU64()
	}
	if binPath := ResolvePQCUpdaterBinary(); binPath != "" {
		return runPQCUpdaterBinary(ctx, binPath, "verify", req, "")
	}
	return verifyPQCUpdateInProcess(req)
}

func StagePQCUpdate(ctx context.Context, req UpdaterRequest, stateDir string) (UpdaterResult, error) {
	cleanDir := strings.TrimSpace(stateDir)
	if cleanDir == "" {
		return UpdaterResult{
			Verifier: UpdaterVerifierGo,
			Status:   "rejected",
			Detail:   "state_dir is required",
		}, errors.New("state_dir is required")
	}
	req.StateDir = cleanDir
	if req.NowUnix == 0 {
		req.NowUnix = currentUnixU64()
	}
	if binPath := ResolvePQCUpdaterBinary(); binPath != "" {
		return runPQCUpdaterBinary(ctx, binPath, "stage", req, cleanDir)
	}
	return stagePQCUpdateInProcess(req, cleanDir)
}

func runPQCUpdaterBinary(
	ctx context.Context,
	binPath string,
	subcommand string,
	req UpdaterRequest,
	stateDir string,
) (UpdaterResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	raw, err := json.Marshal(req)
	if err != nil {
		return UpdaterResult{Verifier: UpdaterVerifierRust, Status: "rejected", Detail: err.Error()}, err
	}
	tmpPath, err := writePrivateTempJSON(raw)
	if err != nil {
		return UpdaterResult{Verifier: UpdaterVerifierRust, Status: "rejected", Detail: err.Error()}, err
	}
	defer func() { _ = os.Remove(tmpPath) }()

	args := []string{subcommand, "--request", tmpPath}
	if subcommand == "stage" {
		args = append(args, "--state-dir", stateDir)
	}
	runCtx, cancel := context.WithTimeout(ctx, pqcUpdaterExecTimeout)
	defer cancel()

	cmd := exec.CommandContext(runCtx, binPath, args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	runErr := cmd.Run()
	return decodePQCUpdaterBinaryOutput(subcommand, stdout.Bytes(), stderr.Bytes(), runErr)
}

func decodePQCUpdaterBinaryOutput(subcommand string, stdout, stderr []byte, runErr error) (UpdaterResult, error) {
	var res UpdaterResult
	parseErr := json.Unmarshal(bytes.TrimSpace(stdout), &res)
	if res.Verifier == "" {
		res.Verifier = UpdaterVerifierRust
	}
	if parseErr != nil {
		detail := firstNonEmptyErrorDetail(string(stderr), runErr, parseErr)
		res.Status = "rejected"
		res.Detail = detail
		return res, fmt.Errorf("solir-pqc-updater %s failed: %s", subcommand, detail)
	}
	if runErr != nil || !res.OK {
		detail := firstNonEmptyErrorDetail(res.Detail, errors.New(strings.TrimSpace(string(stderr))), runErr)
		return res, fmt.Errorf("solir-pqc-updater %s rejected: %s", subcommand, detail)
	}
	return res, nil
}

func firstNonEmptyErrorDetail(primary string, errs ...error) string {
	if s := strings.TrimSpace(primary); s != "" {
		return s
	}
	for _, err := range errs {
		if err != nil && strings.TrimSpace(err.Error()) != "" {
			return strings.TrimSpace(err.Error())
		}
	}
	return "unknown error"
}

func writePrivateTempJSON(data []byte) (string, error) {
	f, err := os.CreateTemp("", "solir-pqc-req-*.json")
	if err != nil {
		return "", fmt.Errorf("create temp updater request: %w", err)
	}
	path := f.Name()
	keep := false
	defer func() {
		if !keep {
			_ = f.Close()
			_ = os.Remove(path)
		}
	}()
	if err := os.Chmod(path, 0o600); err != nil {
		return "", fmt.Errorf("chmod temp updater request: %w", err)
	}
	if _, err := f.Write(data); err != nil {
		return "", fmt.Errorf("write temp updater request: %w", err)
	}
	if err := f.Close(); err != nil {
		return "", fmt.Errorf("close temp updater request: %w", err)
	}
	keep = true
	return path, nil
}

func verifyPQCUpdateInProcess(req UpdaterRequest) (UpdaterResult, error) {
	payload, hasPayload, err := loadUpdaterPayload(req)
	if err != nil {
		return failedGoUpdaterResult(req, "IO_ERROR", err.Error()), err
	}
	if err := verifyUpdaterTUFAndSignatures(req, payload, hasPayload); err != nil {
		return failedGoUpdaterResult(req, "VERIFICATION_FAILED", err.Error()), err
	}
	return UpdaterResult{
		OK:              true,
		Verifier:        UpdaterVerifierGo,
		VerifiedDualPQC: true,
		Version:         req.Manifest.Version,
		VersionLabel:    req.Manifest.VersionLabel,
		ManifestSeq:     req.Manifest.ManifestSeq,
		Status:          "verified",
		Detail:          "ed25519 + ml-dsa-87 dual signature and tuf checks passed",
	}, nil
}

func stagePQCUpdateInProcess(req UpdaterRequest, stateDir string) (UpdaterResult, error) {
	payload, hasPayload, err := loadUpdaterPayload(req)
	if err != nil {
		return failedGoUpdaterResult(req, "IO_ERROR", err.Error()), err
	}
	if !hasPayload {
		err = errors.New("bundle payload path or payloadHex is required for stage")
		return failedGoUpdaterResult(req, "MISSING_PAYLOAD", err.Error()), err
	}
	if err := verifyUpdaterTUFAndSignatures(req, payload, true); err != nil {
		return failedGoUpdaterResult(req, "VERIFICATION_FAILED", err.Error()), err
	}
	stagedPath, err := writeAtomicStagedBundle(stateDir, req.Manifest.Version, req.Manifest.ManifestSeq, payload)
	if err != nil {
		return failedGoUpdaterResult(req, "IO_ERROR", err.Error()), err
	}
	return UpdaterResult{
		OK:              true,
		Verifier:        UpdaterVerifierGo,
		VerifiedDualPQC: true,
		Version:         req.Manifest.Version,
		VersionLabel:    req.Manifest.VersionLabel,
		ManifestSeq:     req.Manifest.ManifestSeq,
		Staged:          true,
		StagedPath:      stagedPath,
		StageDir:        stateDir,
		Status:          "staged",
		Detail:          "verified dual-pqc bundle staged atomically",
	}, nil
}

func writeAtomicStagedBundle(stateDir string, version, seq uint64, payload []byte) (string, error) {
	releaseDir := filepath.Join(stateDir, fmt.Sprintf("v%d-seq%d", version, seq))
	if err := os.MkdirAll(releaseDir, 0o700); err != nil {
		return "", fmt.Errorf("mkdir release dir: %w", err)
	}
	tmpPath := filepath.Join(releaseDir, "bundle.bin.tmp")
	finalPath := filepath.Join(releaseDir, "bundle.bin")
	if err := os.WriteFile(tmpPath, payload, 0o600); err != nil {
		return "", fmt.Errorf("write temp bundle: %w", err)
	}
	if err := os.Rename(tmpPath, finalPath); err != nil {
		return "", fmt.Errorf("rename staged bundle: %w", err)
	}
	activeMarker := filepath.Join(stateDir, "active_version.txt")
	prevMarker := filepath.Join(stateDir, "previous_version.txt")
	if prev, err := os.ReadFile(activeMarker); err == nil {
		if writePrevErr := os.WriteFile(prevMarker, prev, 0o600); writePrevErr != nil {
			return "", fmt.Errorf("write previous marker: %w", writePrevErr)
		}
	}
	if err := os.WriteFile(activeMarker, []byte(releaseDir), 0o600); err != nil {
		return "", fmt.Errorf("write active marker: %w", err)
	}
	return finalPath, nil
}

func loadUpdaterPayload(req UpdaterRequest) ([]byte, bool, error) {
	path := firstNonEmptyStr(req.PayloadPath, req.Manifest.BundlePath)
	if path != "" {
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, false, fmt.Errorf("read update bundle %s: %w", path, err)
		}
		return data, true, nil
	}
	hexData := firstNonEmptyStr(req.PayloadHex, req.Manifest.PayloadHex)
	if hexData != "" {
		data, err := hex.DecodeString(hexData)
		if err != nil {
			return nil, false, fmt.Errorf("decode payload hex: %w", err)
		}
		return data, true, nil
	}
	if req.Manifest.ExpectedBytes == 0 {
		return []byte{}, true, nil
	}
	return nil, false, nil
}

func verifyUpdaterTUFAndSignatures(req UpdaterRequest, payload []byte, hasPayload bool) error {
	m := req.Manifest
	if m.Version <= req.CurrentVersion {
		return fmt.Errorf("rollback detected: current=%d incoming=%d", req.CurrentVersion, m.Version)
	}
	if m.ManifestSeq <= req.LastManifestSeq {
		return fmt.Errorf("manifest sequence rollback: last=%d incoming=%d", req.LastManifestSeq, m.ManifestSeq)
	}
	if m.ExpiresUnix <= req.NowUnix {
		return fmt.Errorf("metadata expired: expires_unix=%d now_unix=%d", m.ExpiresUnix, req.NowUnix)
	}
	if err := verifyUpdaterDigests(m, payload, hasPayload); err != nil {
		return err
	}
	signingMsg := CanonicalUpdaterSigningBytes(m.Version, m.ManifestSeq, m.ExpiresUnix, m.SHA256Hex, m.SnapshotSHA512Hex)
	if err := verifyUpdaterEd25519(req, signingMsg); err != nil {
		return err
	}
	return verifyUpdaterMLDSA87(req, signingMsg)
}

func verifyUpdaterDigests(m UpdaterManifest, payload []byte, hasPayload bool) error {
	wantSHA256 := strings.ToLower(strings.TrimSpace(m.SHA256Hex))
	wantSnap512 := strings.ToLower(strings.TrimSpace(m.SnapshotSHA512Hex))
	if _, err := decodeFixedUpdaterHex(wantSHA256, 32, "sha256"); err != nil {
		return err
	}
	if _, err := decodeFixedUpdaterHex(wantSnap512, 64, "snapshot sha512"); err != nil {
		return err
	}
	if !hasPayload {
		return nil
	}
	if uint64(len(payload)) != m.ExpectedBytes {
		return fmt.Errorf("exact size mismatch: expected=%d actual=%d", m.ExpectedBytes, len(payload))
	}
	if ComputeUpdaterSHA256Hex(payload) != wantSHA256 {
		return errors.New("sha256 digest mismatch")
	}
	if ComputeUpdaterSnapshotSHA512(m.Version, m.ManifestSeq, m.ExpiresUnix, payload) != wantSnap512 {
		return errors.New("snapshot sha512 mix-and-match mismatch")
	}
	return nil
}

func verifyUpdaterEd25519(req UpdaterRequest, signingMsg []byte) error {
	pubHex := firstNonEmptyStr(req.Ed25519PubHex, req.Manifest.Ed25519PubHex)
	sigHex := firstNonEmptyStr(req.Ed25519SigHex, req.Manifest.Ed25519SigHex)
	if sigHex == "" {
		return errors.New("missing ed25519 signature")
	}
	pub, err := decodeFixedUpdaterHex(pubHex, ed25519.PublicKeySize, "ed25519 public key")
	if err != nil {
		return err
	}
	sig, err := decodeFixedUpdaterHex(sigHex, ed25519.SignatureSize, "ed25519 signature")
	if err != nil {
		return err
	}
	if !ed25519.Verify(ed25519.PublicKey(pub), signingMsg, sig) {
		return errors.New("invalid ed25519 signature")
	}
	return nil
}

func verifyUpdaterMLDSA87(req UpdaterRequest, signingMsg []byte) error {
	pubHex := firstNonEmptyStr(req.MLDSA87PubHex, req.Manifest.MLDSA87PubHex)
	sigHex := firstNonEmptyStr(req.MLDSA87SigHex, req.Manifest.MLDSA87SigHex)
	if sigHex == "" {
		return errors.New("missing ml-dsa-87 signature")
	}
	pubBytes, err := decodeFixedUpdaterHex(pubHex, mldsa87.PublicKeySize, "ml-dsa-87 public key")
	if err != nil {
		return err
	}
	if isAllZeroUpdaterBytes(pubBytes) {
		return errors.New("ml-dsa-87 public key cannot be all zero")
	}
	sigBytes, err := decodeFixedUpdaterHex(sigHex, mldsa87.SignatureSize, "ml-dsa-87 signature")
	if err != nil {
		return err
	}
	var pk mldsa87.PublicKey
	if err := pk.UnmarshalBinary(pubBytes); err != nil {
		return fmt.Errorf("invalid ml-dsa-87 public key: %w", err)
	}
	if !mldsa87.Verify(&pk, signingMsg, []byte(UpdaterSigningContext), sigBytes) {
		return errors.New("invalid ml-dsa-87 signature")
	}
	return nil
}

func decodeFixedUpdaterHex(raw string, want int, label string) ([]byte, error) {
	decoded, err := hex.DecodeString(strings.TrimSpace(raw))
	if err != nil {
		return nil, fmt.Errorf("invalid %s hex: %w", label, err)
	}
	if len(decoded) != want {
		return nil, fmt.Errorf("invalid %s length: got %d want %d", label, len(decoded), want)
	}
	return decoded, nil
}

func isAllZeroUpdaterBytes(data []byte) bool {
	var acc byte
	for _, b := range data {
		acc |= b
	}
	return acc == 0
}

func firstNonEmptyStr(primary, fallback string) string {
	if trimmed := strings.TrimSpace(primary); trimmed != "" {
		return trimmed
	}
	return strings.TrimSpace(fallback)
}

func currentUnixU64() uint64 {
	sec := time.Now().UTC().Unix()
	if sec <= 0 {
		return 0
	}
	return uint64(sec)
}

func failedGoUpdaterResult(req UpdaterRequest, code, detail string) UpdaterResult {
	return UpdaterResult{
		OK:              false,
		Verifier:        UpdaterVerifierGo,
		VerifiedDualPQC: false,
		Version:         req.Manifest.Version,
		VersionLabel:    req.Manifest.VersionLabel,
		ManifestSeq:     req.Manifest.ManifestSeq,
		Staged:          false,
		StageDir:        req.StateDir,
		Status:          "rejected",
		ErrorCode:       code,
		Detail:          detail,
	}
}
