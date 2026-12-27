package clef

import (
	"context"
	"errors"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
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

func (g *Gateway) authorizeVerification(ctx context.Context, v *verificationRun) error {
	cfg, err := loadProjectConfigForRun(v.repo)
	if err != nil {
		return err
	}
	current, ok := cfg.FindScript("scripts", "verify")
	if !ok || current.ContentSHA256 != v.script.ContentSHA256 || cfg.RequireQualityGate != v.gate {
		return errors.New("verification command changed; run /verify again")
	}
	strict := g.currentPermissionMode() == clefpb.PermissionMode_PERMISSION_MODE_STRICT
	if v.consent != "" {
		if v.consent != v.script.ContentSHA256 {
			return errors.New("verification consent expired after command change")
		}
		if !strict {
			return nil
		}
	}
	if !v.gate {
		trusted, trustErr := g.verifyOrApproveProjectScriptTrust(nil, v.wave.ProjectID, cfg.ConfigPath, v.script, false)
		if trustErr != nil || (trusted && !strict) {
			return trustErr
		}
	}
	return g.requestBatchApproval(ctx, v, cfg.ConfigPath)
}

func (g *Gateway) requestBatchApproval(ctx context.Context, v *verificationRun, configPath string) error {
	conn := g.localVerificationPeer()
	if conn == nil {
		return errors.New("local verification approval required")
	}
	reply, _, err := g.requestApproval(ctx, conn, &clefpb.ApprovalRequest{
		ApprovalId: "ap-verify-" + v.wave.WaveID, SessionId: v.parent.GetId(), ProjectId: v.wave.ProjectID, RunId: v.wave.WaveID,
		Kind: clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION, RiskLevel: clefpb.RiskLevel_RISK_LEVEL_HIGH,
		TargetResource: v.checkLabel(), ImpactScope: "Verify this batch, including up to two repairs",
	}, "solir", "command_execution", configPath, v.script.ContentSHA256)
	if err != nil {
		return err
	}
	if reply.GetGrantScope() != clefpb.GrantScope_GRANT_SCOPE_ONCE && reply.GetGrantScope() != clefpb.GrantScope_GRANT_SCOPE_PROJECT {
		return errors.New("verification not authorized")
	}
	return nil
}

func (g *Gateway) localVerificationPeer() *peerConn {
	g.peersMu.RLock()
	defer g.peersMu.RUnlock()
	for p := range g.peers {
		if isLocalIPCTransport(p.peer.Transport) {
			return p
		}
	}
	return nil
}
