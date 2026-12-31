package clef

import (
	"context"
	"errors"
	"fmt"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
)

type verificationGrant uint8

const (
	consentedVerification verificationGrant = iota + 1
	trustedVerification
	approvedVerification
)

func (g *Gateway) checkBatchConsent(conn *peerConn, parent *clefpb.Session, in *clefpb.SendPromptRequest) error {
	digest := in.GetVerifyScriptSha256()
	if digest == "" {
		return nil
	}
	if in.GetWorkspaceMode() != "coordinate" || !g.isProjectMainChatSession(parent) {
		return errors.New("verification consent requires a project coordinator")
	}
	if err := requireLocalIPCPeer(conn, "verification consent requires local submission"); err != nil {
		return err
	}
	_, repo, err := g.resolveLocalProjectDir(parent.GetProjectId())
	if err != nil {
		return err
	}
	cfg, err := loadProjectConfigForRun(repo)
	if err != nil {
		return err
	}
	script, ok := cfg.FindScript("scripts", "verify")
	if !ok || script.ContentSHA256 != digest {
		return errors.New("verification command changed; refresh project settings before sending")
	}
	return nil
}

func (v *verificationRun) currentConfig() (hooks.ProjectConfig, error) {
	cfg, err := loadProjectConfigForRun(v.repo)
	if err != nil {
		return hooks.ProjectConfig{}, err
	}
	current, ok := cfg.FindScript("scripts", "verify")
	if !ok || current.ContentSHA256 == "" || current != v.script || cfg.RequireQualityGate != v.gate {
		return hooks.ProjectConfig{}, errors.New("verification command changed. Run /verify again")
	}
	return cfg, nil
}

func (g *Gateway) strictVerification(v *verificationRun) bool {
	return g.currentPermissionMode() == clefpb.PermissionMode_PERMISSION_MODE_STRICT || g.effectivePermissionMode(v.parent.GetId()) == clefpb.PermissionMode_PERMISSION_MODE_STRICT
}

func (g *Gateway) authorizeVerification(ctx context.Context, v *verificationRun) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	cfg, err := v.currentConfig()
	if err != nil {
		return err
	}
	strict := g.strictVerification(v)
	if v.consent != "" {
		if v.consent != v.script.ContentSHA256 {
			return errors.New("verification consent expired after command change")
		}
		if !strict {
			v.grant = consentedVerification
			return nil
		}
	}
	if !v.gate && !strict {
		trusted, trustErr := g.verifyOrApproveProjectScriptTrust(nil, v.wave.ProjectID, cfg.ConfigPath, v.script, false)
		if trustErr != nil {
			return trustErr
		}
		if trusted {
			v.grant = trustedVerification
			return nil
		}
	}
	if err = g.requestBatchApproval(ctx, v, cfg.ConfigPath); err != nil {
		return err
	}
	v.grant = approvedVerification
	return nil
}

func (g *Gateway) checkVerificationGrant(v *verificationRun) error {
	cfg, err := v.currentConfig()
	if err != nil {
		return err
	}
	if v.grant == approvedVerification {
		if v.rememberedGrant != nil && (g.strictVerification(v) || !v.rememberedGrant()) {
			return errors.New("project verification approval revoked")
		}
		return nil
	}
	if g.strictVerification(v) {
		return errors.New("verification now requires local approval")
	}
	if v.grant == consentedVerification && v.consent == v.script.ContentSHA256 {
		return nil
	}
	if v.grant != trustedVerification || v.gate {
		return errors.New("verification has no current authorization")
	}
	return g.checkTrustedScript(v, cfg.ConfigPath)
}

func (g *Gateway) checkTrustedScript(v *verificationRun, path string) error {
	trusted, err := g.verifyOrApproveProjectScriptTrust(nil, v.wave.ProjectID, path, v.script, false)
	if err != nil {
		return err
	}
	if !trusted {
		return errors.New("verification script trust revoked")
	}
	return nil
}

func (v *verificationRun) approvalScope() string {
	remaining := v.wave.RepairLimit - v.wave.RepairsUsed
	if v.manualVerification() || remaining <= 0 {
		return "Review and run checks without automatic edits"
	}
	return fmt.Sprintf("Review and run checks. Allow up to %d automatic edit attempts in total, including retries after no changes and failed attempts.", remaining)
}

func (g *Gateway) requestBatchApproval(ctx context.Context, v *verificationRun, configPath string) error {
	conn := g.localVerificationPeer()
	if conn == nil {
		return errors.New("local verification approval required")
	}
	req := &clefpb.ApprovalRequest{
		ApprovalId: "ap-verify-" + v.wave.WaveID, SessionId: v.parent.GetId(), ProjectId: v.wave.ProjectID, RunId: v.wave.WaveID,
		Kind: clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION, RiskLevel: clefpb.RiskLevel_RISK_LEVEL_HIGH,
		TargetResource: v.checkLabel(), ImpactScope: v.approvalScope(),
	}
	if g.strictVerification(v) {
		ctx = context.WithValue(ctx, agentRunKey{}, agentRun{mode: auth.AgentAsk})
	}
	scope := []string{configPath, v.script.ContentSHA256}
	reply, _, err := g.requestApproval(ctx, conn, req, "solir", "command_execution", scope...)
	if err != nil {
		return err
	}
	switch reply.GetGrantScope() {
	case clefpb.GrantScope_GRANT_SCOPE_ONCE:
		return nil
	case clefpb.GrantScope_GRANT_SCOPE_PROJECT:
		v.rememberedGrant = func() bool {
			return g.approvalRule(conn, req, "solir", "command_execution", scope).Status == auth.TrustStatusTrusted
		}
		return nil
	default:
		return errors.New("verification not authorized")
	}
}

func (g *Gateway) localVerificationPeer() *peerConn {
	for _, p := range g.snapshotPeers() {
		if isLocalIPCTransport(p.peer.Transport) {
			return p
		}
	}
	return nil
}
