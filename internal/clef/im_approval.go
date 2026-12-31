package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/packages/i18n"
)

func (g *Gateway) notifyIMApprovalAsync(req *clefpb.ApprovalRequest) {
	if g.pluginMgr == nil || req == nil {
		return
	}
	notice := plugins.IMApprovalNotice{
		ApprovalID:  req.GetApprovalId(),
		ProjectID:   req.GetProjectId(),
		SessionID:   req.GetSessionId(),
		RunID:       req.GetRunId(),
		Operation:   req.GetTargetResource(),
		Summary:     req.GetImpactScope(),
		ImpactScope: req.GetImpactScope(),
		RiskLevel:   req.GetRiskLevel().String(),
		DeepLinkURL: "solir://approvals/" + strings.TrimSpace(req.GetApprovalId()),
	}
	canInteractive := !isApprovalRequestRedline(req)
	parentCtx := g.baseCtx
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	g.asyncWG.Go(func() {
		notifyCtx, cancel := approvalNotificationBudget.bind(parentCtx)
		defer cancel()
		if err := g.pluginMgr.NotifyApprovalToIMPlugins(notifyCtx, notice, canInteractive); err != nil {
			slog.Debug("im plugin approval notify failed", "approvalId", notice.ApprovalID, "err", err)
		}
	})
}

func isApprovalRequestRedline(req *clefpb.ApprovalRequest) bool {
	if req == nil {
		return true
	}
	risk := req.GetRiskLevel()
	if risk != clefpb.RiskLevel_RISK_LEVEL_LOW && risk != clefpb.RiskLevel_RISK_LEVEL_MEDIUM {
		return true
	}
	switch req.GetKind() {
	case clefpb.ApprovalKind_APPROVAL_KIND_PATH_ACCESS, clefpb.ApprovalKind_APPROVAL_KIND_DOMAIN_ACCESS:
		return true
	}
	redline, _ := auth.IsKernelRedline(auth.GuardianActionInput{
		SessionID:      req.GetSessionId(),
		ProjectID:      req.GetProjectId(),
		ActionKind:     "im_non_redline_approval",
		TargetResource: req.GetTargetResource(),
		Command:        req.GetImpactScope(),
	})
	return redline
}

func (g *Gateway) handlePluginIMCardAction(_ context.Context, ev plugins.IMCardActionEvent) error {
	targetID := strings.TrimSpace(ev.TargetID)
	if targetID == "" {
		return errors.New("card action target id is required")
	}
	decision := strings.ToLower(strings.TrimSpace(ev.Decision))
	if decision != "approved" && decision != "rejected" {
		return fmt.Errorf("invalid card action decision %q", ev.Decision)
	}
	ev.TargetID = targetID
	ev.Decision = decision
	projectID, gateID, err := g.resolveIMDecisionGateTarget(targetID, strings.TrimSpace(ev.ProjectID))
	if err != nil {
		return err
	}
	if gateID != "" {
		return g.resolveDecisionGateFromIM(projectID, gateID, ev)
	}
	return g.resolveApprovalFromIM(ev)
}

func (g *Gateway) resolveIMDecisionGateTarget(targetID, projectID string) (string, string, error) {
	if rest, ok := strings.CutPrefix(targetID, "gate:"); ok {
		pid, gid, found := strings.Cut(rest, ":")
		pid = strings.TrimSpace(pid)
		gid = strings.TrimSpace(gid)
		if !found || pid == "" || gid == "" || projectID != "" && projectID != pid {
			return "", "", errors.New("invalid decision gate target")
		}
		return pid, gid, nil
	}
	if g.orch == nil {
		return "", "", nil
	}
	match, err := g.orch.GateProject(targetID, projectID)
	if err != nil || match == "" {
		return "", "", err
	}
	return match, targetID, nil
}

func (g *Gateway) permitsIMAction(ev plugins.IMCardActionEvent) bool {
	if !g.pluginMgr.PluginAllowsNonRedlineApproval(ev.PluginID) {
		return false
	}
	cfg, _, _ := g.pluginsReg.ConfigSnapshot(ev.PluginID)
	return cfg["default_chat_id"] != "" && cfg["default_chat_id"] == ev.ChatID
}

func (g *Gateway) resolveDecisionGateFromIM(projectID, gateID string, ev plugins.IMCardActionEvent) error {
	if g.orch == nil {
		return errors.New("orchestration store is not initialized")
	}
	if !g.permitsIMAction(ev) {
		return errors.New("decision gate requires an authorized IM channel")
	}
	approved := ev.Decision == "approved"
	resolvedBy := fmt.Sprintf("im:%s:%s", ev.PluginID, fallbackStr(ev.Actor, ev.ChatID))
	_, err := g.commitGate(gateAnswer(projectID, gateID, approved, resolvedBy))
	return err
}

func formatIMApprovalDecisionNotice(locale, decision, actor, channel, comment string) string {
	cat := i18n.ForLocale(locale)
	params := map[string]string{
		"actor":   fallbackStr(actor, "IM User"),
		"channel": channel,
		"comment": strings.TrimSpace(comment),
	}
	if decision == "approved" {
		return cat.T("card.approvedNotice", params)
	}
	return cat.T("card.rejectedNotice", params)
}

func (g *Gateway) resolveApprovalFromIM(ev plugins.IMCardActionEvent) error {
	rec := g.approvalSnapshot(ev.TargetID)
	if rec == nil {
		return fmt.Errorf("approval target %q not found", ev.TargetID)
	}
	if rec.GetStatus() != clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING {
		return fmt.Errorf("approval %q is already %s", ev.TargetID, rec.GetStatus().String())
	}
	if refusalErr := g.enforceIMApprovalRedline(rec, ev); refusalErr != nil {
		return refusalErr
	}
	if !g.permitsIMAction(ev) {
		g.recordIMApprovalAudit(rec, ev, false)
		return fmt.Errorf("INV-09 approval rejected: plugin %q disallows non-redline approval callbacks", ev.PluginID)
	}
	receipt, _ := g.recordIMApprovalAudit(rec, ev, false)
	updated := proto.Clone(rec).(*clefpb.ApprovalRecord)
	updated.Channel = "im:" + ev.PluginID
	updated.ServerStampHex = receipt.ServerStampHex
	updated.Status = clefpb.ApprovalStatus_APPROVAL_STATUS_REJECTED
	updated.GrantScope = clefpb.GrantScope_GRANT_SCOPE_DENY
	if ev.Decision == "approved" {
		updated.Status = clefpb.ApprovalStatus_APPROVAL_STATUS_APPROVED
		updated.GrantScope = clefpb.GrantScope_GRANT_SCOPE_ONCE
	}
	g.recordApproval(updated)
	g.stateMu.RLock()
	locale := g.locale
	g.stateMu.RUnlock()
	noticeText := formatIMApprovalDecisionNotice(locale, ev.Decision, ev.Actor, updated.Channel, ev.Comment)
	g.approvalWaiters.Deliver(ev.TargetID, approvalWaitResult{
		reply: &clefpb.ApprovalReply{
			ApprovalId: ev.TargetID,
			GrantScope: updated.GetGrantScope(),
			Actor:      fallbackStr(ev.Actor, ev.ChatID),
			Comment:    noticeText,
		},
		stamp: receipt.ServerStampHex,
	})
	return nil
}

func (g *Gateway) enforceIMApprovalRedline(rec *clefpb.ApprovalRecord, ev plugins.IMCardActionEvent) error {
	risk := rec.GetRiskLevel()
	if risk != clefpb.RiskLevel_RISK_LEVEL_LOW && risk != clefpb.RiskLevel_RISK_LEVEL_MEDIUM {
		g.recordIMApprovalAudit(rec, ev, true)
		return fmt.Errorf("INV-09 approval rejected: %s approval %q requires local host Ed25519 signature", risk.String(), rec.GetApprovalId())
	}
	if redline, reason := checkApprovalActionRedline(rec); redline {
		g.recordIMApprovalAudit(rec, ev, true)
		return fmt.Errorf("INV-09 approval rejected: %s", reason)
	}
	return nil
}

func checkApprovalActionRedline(rec *clefpb.ApprovalRecord) (bool, string) {
	switch rec.GetKind() {
	case clefpb.ApprovalKind_APPROVAL_KIND_PATH_ACCESS:
		return true, "host path access grant requires local host Ed25519 signature"
	case clefpb.ApprovalKind_APPROVAL_KIND_DOMAIN_ACCESS:
		return true, "network domain elevation requires local host Ed25519 signature"
	}
	return auth.IsKernelRedline(auth.GuardianActionInput{
		SessionID:      rec.GetSessionId(),
		ProjectID:      rec.GetProjectId(),
		ActionKind:     "im_non_redline_approval",
		TargetResource: rec.GetAction(),
		Command:        rec.GetImpactScope(),
	})
}

func (g *Gateway) recordIMApprovalAudit(
	rec *clefpb.ApprovalRecord,
	ev plugins.IMCardActionEvent,
	destructive bool,
) (auth.AuditReceipt, bool) {
	return g.recordGuardianEvaluation(auth.GuardianActionInput{
		SessionID:      rec.GetSessionId(),
		ProjectID:      rec.GetProjectId(),
		ActionKind:     "im_card_approval",
		TargetResource: rec.GetAction(),
		Command:        rec.GetImpactScope(),
		Transport:      "im:" + ev.PluginID,
		Destructive:    destructive,
	})
}

func (g *Gateway) approvalSnapshot(approvalID string) *clefpb.ApprovalRecord {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	orig := g.approvals[approvalID]
	if orig == nil {
		return nil
	}
	return proto.Clone(orig).(*clefpb.ApprovalRecord)
}
