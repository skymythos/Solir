package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/im"
)

const imNotifyTimeout = 10 * time.Second

func (g *Gateway) initIMManager() {
	var dialCfg im.WSDialConfig
	if g.cfg.IMWSDialConfig != nil {
		dialCfg = *g.cfg.IMWSDialConfig
	}
	g.imManager = im.NewManager(im.ManagerConfig{
		LookupSecret:     g.secrets.Get,
		HostLocale:       g.currentLocale,
		OnInboundMessage: g.handleIMInboundMessage,
		OnCardAction:     g.handleIMCardAction,
		OnStateChanged:   g.publishIMSync,
		HTTPClient:       g.cfg.IMHTTPClient,
		WSDialConfig:     dialCfg,
	})
	g.stateMu.RLock()
	initial := append([]im.ChannelConfig(nil), g.persistedIMChannels...)
	g.stateMu.RUnlock()
	if len(initial) > 0 {
		g.imManager.LoadPersisted(initial)
	}
}

func (g *Gateway) registerIMHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_IM_CHANNELS_LIST] = g.opIMChannelsList
	g.handlers[clefpb.ClefOp_CLEF_OP_IM_CHANNEL_UPSERT] = g.opIMChannelUpsert
	g.handlers[clefpb.ClefOp_CLEF_OP_IM_CHANNEL_TOGGLE] = g.opIMChannelToggle
	g.handlers[clefpb.ClefOp_CLEF_OP_IM_CHANNEL_DELETE] = g.opIMChannelDelete
}

func (g *Gateway) IMManager() *im.Manager {
	return g.imManager
}

func (g *Gateway) currentLocale() string {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	return fallbackStr(g.locale, "en-US")
}

func (g *Gateway) publishIMSync() {
	if g.imManager == nil {
		return
	}
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_EXTENSIBILITY,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_IM_UPDATED,
		"",
		&clefpb.ImChannelsListResponse{Channels: g.listIMChannelEntriesPB()},
	)
}

func (g *Gateway) listIMChannelEntriesPB() []*clefpb.ImChannelEntry {
	if g.imManager == nil {
		return nil
	}
	statuses := g.imManager.ListStatuses()
	out := make([]*clefpb.ImChannelEntry, 0, len(statuses))
	for _, st := range statuses {
		out = append(out, g.imStatusToPB(st))
	}
	return out
}

func (g *Gateway) imStatusToPB(st im.ChannelStatus) *clefpb.ImChannelEntry {
	return &clefpb.ImChannelEntry{
		Id:                      st.Config.ID,
		Provider:                st.Config.Provider,
		DisplayName:             st.Config.DisplayName,
		AppId:                   st.Config.AppID,
		DefaultChatId:           st.Config.DefaultChatID,
		DefaultProjectId:        st.Config.DefaultProjectID,
		Locale:                  st.Config.Locale,
		Enabled:                 st.Config.Enabled,
		AllowNonRedlineApproval: st.Config.AllowNonRedlineApproval,
		HasCredentials:          st.HasCredentials,
		ConnectionState:         st.ConnectionState,
		LastError:               g.scrubber.ScrubString(st.LastError),
		UpdatedAt:               st.Config.UpdatedAt,
	}
}

func (g *Gateway) opIMChannelsList(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	return &clefpb.ImChannelsListResponse{Channels: g.listIMChannelEntriesPB()}, nil
}

func (g *Gateway) opIMChannelUpsert(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.imManager == nil {
		return nil, errors.New("im manager is not initialized")
	}
	var in clefpb.ImChannelUpsertRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	status, err := g.imManager.UpsertChannel(im.ChannelConfig{
		ID:                      strings.TrimSpace(in.GetId()),
		Provider:                strings.TrimSpace(in.GetProvider()),
		DisplayName:             strings.TrimSpace(in.GetDisplayName()),
		AppID:                   strings.TrimSpace(in.GetAppId()),
		DefaultChatID:           strings.TrimSpace(in.GetDefaultChatId()),
		DefaultProjectID:        strings.TrimSpace(in.GetDefaultProjectId()),
		Locale:                  strings.TrimSpace(in.GetLocale()),
		Enabled:                 in.GetEnabled(),
		AllowNonRedlineApproval: in.GetAllowNonRedlineApproval(),
		CredentialKeyRef:        strings.TrimSpace(in.GetCredentialKeyRef()),
	})
	if err != nil {
		return nil, err
	}
	g.savePersistedState()
	g.publishIMSync()
	return g.imStatusToPB(status), nil
}

func (g *Gateway) opIMChannelToggle(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.imManager == nil {
		return nil, errors.New("im manager is not initialized")
	}
	var in clefpb.ImChannelToggleRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	status, err := g.imManager.ToggleChannel(in.GetId(), in.GetEnabled())
	if err != nil {
		return nil, err
	}
	g.savePersistedState()
	g.publishIMSync()
	return g.imStatusToPB(status), nil
}

func (g *Gateway) opIMChannelDelete(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.imManager == nil {
		return nil, errors.New("im manager is not initialized")
	}
	var in clefpb.ImChannelDeleteRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	deleted, err := g.imManager.DeleteChannel(in.GetId())
	if err != nil {
		return nil, err
	}
	if deleted {
		g.savePersistedState()
		g.publishIMSync()
	}
	return &clefpb.ImChannelDeleteResponse{
		Id:      strings.TrimSpace(in.GetId()),
		Deleted: deleted,
	}, nil
}

func (g *Gateway) notifyIMApprovalAsync(req *clefpb.ApprovalRequest) {
	if g.imManager == nil || req == nil {
		return
	}
	input := im.ApprovalNotifyInput{
		ApprovalID:  req.GetApprovalId(),
		ProjectID:   req.GetProjectId(),
		SessionID:   req.GetSessionId(),
		RunID:       req.GetRunId(),
		Action:      req.GetTargetResource(),
		ImpactScope: req.GetImpactScope(),
		RiskLevel:   req.GetRiskLevel().String(),
	}
	g.asyncWG.Go(func() {
		notifyCtx, cancel := context.WithTimeout(g.baseCtx, imNotifyTimeout)
		defer cancel()
		if err := g.imManager.NotifyApproval(notifyCtx, input); err != nil {
			slog.Debug("im approval notify failed", "approvalId", input.ApprovalID, "err", err)
		}
	})
}

func (g *Gateway) handleIMInboundMessage(_ context.Context, msg im.InboundMessage) (string, error) {
	text := strings.TrimSpace(msg.Text)
	if text == "" {
		return "", nil
	}
	lower := strings.ToLower(text)
	if lower == "status" || lower == "/status" {
		g.stateMu.RLock()
		projCount := len(g.projectsMeta)
		pendingCount := g.countPendingApprovalsLocked()
		g.stateMu.RUnlock()
		return g.scrubber.ScrubString(fmt.Sprintf("Solir active: %d project(s), %d pending approval(s)", projCount, pendingCount)), nil
	}
	return g.scrubber.ScrubString(fmt.Sprintf("Received on Solir (%s): %s", msg.Channel, text)), nil
}

func (g *Gateway) countPendingApprovalsLocked() int {
	count := 0
	for _, ap := range g.approvals {
		if ap != nil && ap.GetStatus() == clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING {
			count++
		}
	}
	return count
}

func (g *Gateway) handleIMCardAction(_ context.Context, ev im.CardActionEvent) error {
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
	if projectID, gateID, isGate := g.resolveIMDecisionGateTarget(targetID, ev.ProjectID); isGate {
		return g.resolveDecisionGateFromIM(projectID, gateID, ev)
	}
	return g.resolveApprovalFromIM(ev)
}

func (g *Gateway) resolveIMDecisionGateTarget(targetID, defaultProjectID string) (string, string, bool) {
	if rest, ok := strings.CutPrefix(targetID, "gate:"); ok {
		projID, gateID, splitOK := strings.Cut(rest, ":")
		if splitOK && strings.TrimSpace(projID) != "" && strings.TrimSpace(gateID) != "" {
			return strings.TrimSpace(projID), strings.TrimSpace(gateID), true
		}
	}
	if g.orch == nil {
		return "", "", false
	}
	if cleanProj := strings.TrimSpace(defaultProjectID); cleanProj != "" {
		if hasDecisionGate(g.orch.GetDAG(cleanProj), targetID) {
			return cleanProj, targetID, true
		}
	}
	for _, snap := range g.orch.ExportDAGSnapshots() {
		if hasDecisionGate(snap, targetID) {
			return snap.GetProjectId(), targetID, true
		}
	}
	return "", "", false
}

func hasDecisionGate(snap *clefpb.DagSnapshot, gateID string) bool {
	if snap == nil {
		return false
	}
	for _, gate := range snap.GetGates() {
		if gate != nil && gate.GetId() == gateID {
			return true
		}
	}
	return false
}

func (g *Gateway) resolveDecisionGateFromIM(projectID, gateID string, ev im.CardActionEvent) error {
	if g.orch == nil {
		return errors.New("orchestration store is not initialized")
	}
	approved := ev.Decision == "approved"
	resolvedBy := fmt.Sprintf("im:%s:%s", ev.Provider, fallbackStr(ev.Actor, ev.ChannelID))
	_, snap, err := g.orch.ResolveGate(projectID, gateID, approved, resolvedBy)
	if err != nil {
		return err
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DAG_UPDATED, "", snap)
	if approved {
		g.dispatchReadyDAGTasks(g.baseCtx, g.anyActivePeer(), projectID)
	}
	return nil
}

func (g *Gateway) resolveApprovalFromIM(ev im.CardActionEvent) error {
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
	if !g.imChannelAllowsNonRedline(ev.ChannelID) {
		g.recordIMApprovalAudit(rec, ev, false)
		return fmt.Errorf("INV-09 approval rejected: channel %q disallows non-redline approval callbacks", ev.ChannelID)
	}
	receipt, _ := g.recordIMApprovalAudit(rec, ev, false)
	updated := proto.Clone(rec).(*clefpb.ApprovalRecord)
	updated.Channel = "im:" + ev.Provider
	updated.ServerStampHex = receipt.ServerStampHex
	updated.Status = clefpb.ApprovalStatus_APPROVAL_STATUS_REJECTED
	updated.GrantScope = clefpb.GrantScope_GRANT_SCOPE_DENY
	if ev.Decision == "approved" {
		updated.Status = clefpb.ApprovalStatus_APPROVAL_STATUS_APPROVED
		updated.GrantScope = clefpb.GrantScope_GRANT_SCOPE_ONCE
	}
	g.recordApproval(updated)
	return nil
}

func (g *Gateway) enforceIMApprovalRedline(rec *clefpb.ApprovalRecord, ev im.CardActionEvent) error {
	risk := rec.GetRiskLevel()
	if risk == clefpb.RiskLevel_RISK_LEVEL_CRITICAL || risk == clefpb.RiskLevel_RISK_LEVEL_HIGH {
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

func (g *Gateway) imChannelAllowsNonRedline(channelID string) bool {
	if g.imManager == nil {
		return false
	}
	st, ok := g.imManager.GetChannel(channelID)
	return ok && st.Config.AllowNonRedlineApproval
}

func (g *Gateway) recordIMApprovalAudit(
	rec *clefpb.ApprovalRecord,
	ev im.CardActionEvent,
	destructive bool,
) (auth.AuditReceipt, bool) {
	return g.recordGuardianEvaluation(auth.GuardianActionInput{
		SessionID:      rec.GetSessionId(),
		ProjectID:      rec.GetProjectId(),
		ActionKind:     "im_card_approval",
		TargetResource: rec.GetAction(),
		Command:        rec.GetImpactScope(),
		Transport:      "im:" + ev.Provider,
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
