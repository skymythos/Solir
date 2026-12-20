package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

var BuildVersion = "1.0.0"

const (
	defaultUpdaterVersion     = "1.0.0"
	defaultUpdaterVersionCode = uint64(1)
	updaterStateFileName      = "updater_state.json"
)

var updaterStateMu sync.Mutex

type persistedUpdaterState struct {
	CurrentVersion     string `json:"currentVersion"`
	CurrentVersionCode uint64 `json:"currentVersionCode"`
	LastManifestSeq    uint64 `json:"lastManifestSeq"`
	LatestVersion      string `json:"latestVersion"`
	UpdateAvailable    bool   `json:"updateAvailable"`
	VerifiedDualPQC    bool   `json:"verifiedDualPqc"`
	StagedVersion      string `json:"stagedVersion"`
	StageDir           string `json:"stageDir,omitempty"`
	Status             string `json:"status"`
	Detail             string `json:"detail"`
	CheckedAt          string `json:"checkedAt"`
}

type parsedUpdaterEnvelope struct {
	Manifest        sandbox.UpdaterManifest `json:"manifest"`
	PayloadPath     string                  `json:"payloadPath,omitempty"`
	PayloadHex      string                  `json:"payloadHex,omitempty"`
	CurrentVersion  uint64                  `json:"currentVersion,omitempty"`
	LastManifestSeq uint64                  `json:"lastManifestSeq,omitempty"`
	NowUnix         uint64                  `json:"nowUnix,omitempty"`
	Ed25519PubHex   string                  `json:"ed25519PubHex,omitempty"`
	MLDSA87PubHex   string                  `json:"mlDsa87PubHex,omitempty"`
	Ed25519SigHex   string                  `json:"ed25519SigHex,omitempty"`
	MLDSA87SigHex   string                  `json:"mlDsa87SigHex,omitempty"`
}

func (g *Gateway) registerUpdaterHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_UPDATER_CHECK] = g.opUpdaterCheck
	g.handlers[clefpb.ClefOp_CLEF_OP_UPDATER_STAGE] = g.opUpdaterStage
}

func (g *Gateway) opUpdaterCheck(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "checking updates requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.UpdaterCheckRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	state := g.loadUpdaterState()
	nowRFC3339 := time.Now().UTC().Format(time.RFC3339)
	manifestRaw := strings.TrimSpace(in.GetManifestJson())
	if manifestRaw == "" {
		fetched, detail, done := g.fetchRemoteUpdaterManifestIfConfigured(ctx, &state, nowRFC3339)
		if done {
			if detail != "" {
				state.Detail = detail
			}
			return g.finishUpToDateCheck(&state, nowRFC3339)
		}
		manifestRaw = fetched
	}

	verifyReq, err := g.buildUpdaterVerifyRequest(manifestRaw, state)
	if err != nil {
		return nil, err
	}
	res, verifyErr := sandbox.VerifyPQCUpdate(ctx, verifyReq)
	state.CheckedAt = nowRFC3339
	if verifyErr != nil {
		state.UpdateAvailable = false
		state.VerifiedDualPQC = false
		state.Status = "rejected"
		state.Detail = formatUpdaterDetail(res.Verifier, verifyErr.Error())
		if saveErr := g.saveUpdaterState(state); saveErr != nil {
			return nil, fmt.Errorf("%w (persist failed: %w)", verifyErr, saveErr)
		}
		g.publishUpdaterState(updaterStateToPB(state))
		return nil, verifyErr
	}

	latest := formatUpdaterVersion(res.Version, res.VersionLabel)
	state.LatestVersion = latest
	state.UpdateAvailable = true
	state.VerifiedDualPQC = res.VerifiedDualPQC
	state.Status = "update_available"
	state.Detail = formatUpdaterDetail(res.Verifier, res.Detail)
	if err := g.saveUpdaterState(state); err != nil {
		return nil, err
	}
	resp := updaterStateToPB(state)
	g.publishUpdaterState(resp)
	return resp, nil
}

func (g *Gateway) opUpdaterStage(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "staging updates requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.UpdaterStageRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	state := g.loadUpdaterState()
	stageReq, err := g.buildUpdaterStageRequest(&in, state)
	if err != nil {
		return nil, err
	}
	stageDir := filepath.Join(g.cfg.SolirHome, "updates", "staged")
	nowRFC3339 := time.Now().UTC().Format(time.RFC3339)

	res, stageErr := sandbox.StagePQCUpdate(ctx, stageReq, stageDir)
	state.CheckedAt = nowRFC3339
	if stageErr != nil {
		state.VerifiedDualPQC = false
		state.Status = "stage_rejected"
		state.Detail = formatUpdaterDetail(res.Verifier, stageErr.Error())
		if saveErr := g.saveUpdaterState(state); saveErr != nil {
			return nil, fmt.Errorf("%w (persist failed: %w)", stageErr, saveErr)
		}
		g.publishUpdaterState(updaterStateToPB(state))
		return nil, stageErr
	}

	stagedVer := formatUpdaterVersion(res.Version, res.VersionLabel)
	state.LatestVersion = stagedVer
	state.StagedVersion = stagedVer
	state.StageDir = stageDir
	state.UpdateAvailable = true
	state.VerifiedDualPQC = res.VerifiedDualPQC
	state.LastManifestSeq = res.ManifestSeq
	state.Status = "staged"
	state.Detail = formatUpdaterDetail(res.Verifier, res.StagedPath)
	if err := g.saveUpdaterState(state); err != nil {
		return nil, err
	}
	g.publishUpdaterState(updaterStateToPB(state))
	return &clefpb.UpdaterStageResponse{
		Staged:   true,
		Version:  stagedVer,
		StageDir: stageDir,
		Detail:   state.Detail,
	}, nil
}

func (g *Gateway) buildUpdaterVerifyRequest(rawJSON string, state persistedUpdaterState) (sandbox.UpdaterRequest, error) {
	req, err := decodeUpdaterManifestJSON(rawJSON)
	if err != nil {
		return sandbox.UpdaterRequest{}, err
	}
	if req.CurrentVersion == 0 {
		req.CurrentVersion = state.CurrentVersionCode
	}
	if req.LastManifestSeq == 0 {
		req.LastManifestSeq = state.LastManifestSeq
	}
	if err := g.validateUpdaterBundlePath(req.PayloadPath); err != nil {
		return sandbox.UpdaterRequest{}, err
	}
	if err := g.validateUpdaterBundlePath(req.Manifest.BundlePath); err != nil {
		return sandbox.UpdaterRequest{}, err
	}
	return req, nil
}

func (g *Gateway) buildUpdaterStageRequest(in *clefpb.UpdaterStageRequest, state persistedUpdaterState) (sandbox.UpdaterRequest, error) {
	rawJSON := strings.TrimSpace(in.GetManifestJson())
	if rawJSON == "" {
		return sandbox.UpdaterRequest{}, errors.New("manifest_json is required")
	}
	req, err := decodeUpdaterManifestJSON(rawJSON)
	if err != nil {
		return sandbox.UpdaterRequest{}, err
	}
	if req.CurrentVersion == 0 {
		req.CurrentVersion = state.CurrentVersionCode
	}
	if req.LastManifestSeq == 0 {
		req.LastManifestSeq = state.LastManifestSeq
	}
	if v := strings.TrimSpace(in.GetBundlePath()); v != "" {
		req.PayloadPath = v
	}
	if v := strings.TrimSpace(in.GetEd25519SigHex()); v != "" {
		req.Ed25519SigHex = v
	}
	if v := strings.TrimSpace(in.GetMlDsa_87SigHex()); v != "" {
		req.MLDSA87SigHex = v
	}
	if v := strings.TrimSpace(in.GetEd25519PubHex()); v != "" {
		req.Ed25519PubHex = v
	}
	if v := strings.TrimSpace(in.GetMlDsa_87PubHex()); v != "" {
		req.MLDSA87PubHex = v
	}
	if err := g.validateUpdaterBundlePath(req.PayloadPath); err != nil {
		return sandbox.UpdaterRequest{}, err
	}
	if err := g.validateUpdaterBundlePath(req.Manifest.BundlePath); err != nil {
		return sandbox.UpdaterRequest{}, err
	}
	return req, nil
}

func (g *Gateway) validateUpdaterBundlePath(raw string) error {
	clean := strings.TrimSpace(raw)
	if clean == "" {
		return nil
	}
	return sandbox.ValidateGrantPath(clean, g.cfg.UserHome)
}

func decodeUpdaterManifestJSON(rawJSON string) (sandbox.UpdaterRequest, error) {
	var env parsedUpdaterEnvelope
	if err := json.Unmarshal([]byte(rawJSON), &env); err == nil && env.Manifest.Version > 0 {
		return sandbox.UpdaterRequest{
			Manifest:        env.Manifest,
			PayloadPath:     strings.TrimSpace(env.PayloadPath),
			PayloadHex:      strings.TrimSpace(env.PayloadHex),
			CurrentVersion:  env.CurrentVersion,
			LastManifestSeq: env.LastManifestSeq,
			NowUnix:         env.NowUnix,
			Ed25519PubHex:   strings.TrimSpace(env.Ed25519PubHex),
			MLDSA87PubHex:   strings.TrimSpace(env.MLDSA87PubHex),
			Ed25519SigHex:   strings.TrimSpace(env.Ed25519SigHex),
			MLDSA87SigHex:   strings.TrimSpace(env.MLDSA87SigHex),
		}, nil
	}
	var manifest sandbox.UpdaterManifest
	if err := json.Unmarshal([]byte(rawJSON), &manifest); err != nil {
		return sandbox.UpdaterRequest{}, fmt.Errorf("decode updater manifest_json: %w", err)
	}
	if manifest.Version == 0 {
		return sandbox.UpdaterRequest{}, errors.New("updater manifest version must be positive")
	}
	return sandbox.UpdaterRequest{
		Manifest:      manifest,
		PayloadPath:   strings.TrimSpace(manifest.BundlePath),
		PayloadHex:    strings.TrimSpace(manifest.PayloadHex),
		Ed25519PubHex: strings.TrimSpace(manifest.Ed25519PubHex),
		MLDSA87PubHex: strings.TrimSpace(manifest.MLDSA87PubHex),
		Ed25519SigHex: strings.TrimSpace(manifest.Ed25519SigHex),
		MLDSA87SigHex: strings.TrimSpace(manifest.MLDSA87SigHex),
	}, nil
}

func (g *Gateway) updaterStatePath() string {
	return filepath.Join(g.cfg.SolirHome, "meta", updaterStateFileName)
}

func (g *Gateway) fetchRemoteUpdaterManifestIfConfigured(ctx context.Context, state *persistedUpdaterState, _ string) (string, string, bool) {
	feedURL := strings.TrimSpace(os.Getenv("SOLIR_UPDATE_MANIFEST_URL"))
	if feedURL == "" || strings.EqualFold(feedURL, "disabled") {
		return "", "", true
	}
	raw, status, err := sandbox.FetchRemoteUpdaterManifest(ctx, feedURL)
	if err != nil {
		state.Status = "up_to_date"
		return "", formatUpdaterDetail("feed", fmt.Sprintf("offline or unavailable (status=%d): %v", status, err)), true
	}
	if raw == "" {
		return "", "", true
	}
	return raw, "", false
}

func (g *Gateway) finishUpToDateCheck(state *persistedUpdaterState, nowRFC3339 string) (proto.Message, error) {
	state.CheckedAt = nowRFC3339
	if state.Status == "" {
		state.Status = "up_to_date"
	}
	if err := g.saveUpdaterState(*state); err != nil {
		return nil, err
	}
	resp := updaterStateToPB(*state)
	g.publishUpdaterState(resp)
	return resp, nil
}

func (g *Gateway) loadUpdaterState() persistedUpdaterState {
	curVer := strings.TrimSpace(BuildVersion)
	if curVer == "" {
		curVer = defaultUpdaterVersion
	}
	base := persistedUpdaterState{
		CurrentVersion:     curVer,
		CurrentVersionCode: defaultUpdaterVersionCode,
		LatestVersion:      curVer,
		Status:             "up_to_date",
	}
	updaterStateMu.Lock()
	defer updaterStateMu.Unlock()
	raw, err := os.ReadFile(g.updaterStatePath())
	if err != nil {
		return base
	}
	var parsed persistedUpdaterState
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return base
	}
	if strings.TrimSpace(parsed.CurrentVersion) == "" {
		parsed.CurrentVersion = base.CurrentVersion
	}
	if parsed.CurrentVersionCode == 0 {
		parsed.CurrentVersionCode = base.CurrentVersionCode
	}
	return parsed
}

func (g *Gateway) saveUpdaterState(state persistedUpdaterState) error {
	updaterStateMu.Lock()
	defer updaterStateMu.Unlock()
	path := g.updaterStatePath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("mkdir updater meta dir: %w", err)
	}
	raw, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal updater state: %w", err)
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return fmt.Errorf("write updater state temp: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		return fmt.Errorf("rename updater state: %w", err)
	}
	return nil
}

func (g *Gateway) publishUpdaterState(resp *clefpb.UpdaterStatusResponse) {
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_EXTENSIBILITY,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_UPDATER_STATE,
		"",
		resp,
	)
}

func updaterStateToPB(state persistedUpdaterState) *clefpb.UpdaterStatusResponse {
	return &clefpb.UpdaterStatusResponse{
		CurrentVersion:  state.CurrentVersion,
		LatestVersion:   state.LatestVersion,
		UpdateAvailable: state.UpdateAvailable,
		VerifiedDualPqc: state.VerifiedDualPQC,
		StagedVersion:   state.StagedVersion,
		Status:          state.Status,
		Detail:          state.Detail,
		CheckedAt:       state.CheckedAt,
	}
}

func formatUpdaterVersion(version uint64, label string) string {
	if clean := strings.TrimSpace(label); clean != "" {
		return clean
	}
	return fmt.Sprintf("v%d", version)
}

func formatUpdaterDetail(verifier, detail string) string {
	v := strings.TrimSpace(verifier)
	d := strings.TrimSpace(detail)
	if v == "" {
		return d
	}
	if d == "" {
		return v
	}
	return fmt.Sprintf("[%s] %s", v, d)
}
