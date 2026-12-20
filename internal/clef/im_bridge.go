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
	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/packages/i18n"
)

const imApprovalNotifyTimeout = 10 * time.Second

func (g *Gateway) handleIMInboundEvent(ctx context.Context, ev plugins.IMInboundEvent) (string, error) {
	if g.bridgeIndex == nil {
		return "", errors.New("bridge index is unavailable")
	}
	pluginID := strings.TrimSpace(ev.PluginID)
	chatID := strings.TrimSpace(ev.ChatID)
	msgID := strings.TrimSpace(ev.MessageID)
	text := strings.TrimSpace(ev.Text)
	if pluginID == "" || chatID == "" || msgID == "" || text == "" {
		return "", errors.New("plugin_id, chat_id, message_id, and text are required")
	}
	alreadySeen, err := g.bridgeIndex.MarkInboundSeen(pluginID, msgID)
	if err != nil {
		return "", err
	}
	if alreadySeen {
		return "", nil
	}

	sessionID, toolID, err := g.resolveOrCreateIMSession(ev)
	if err != nil {
		return "", err
	}
	runID := fmt.Sprintf("im-run-%d", time.Now().UTC().UnixNano())
	if g.cfg.Sessions != nil {
		scrubbed := text
		if g.scrubber != nil {
			scrubbed = g.scrubber.ScrubString(text)
		}
		if _, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID:      sessionID,
			CLI:            toolID,
			Type:           "chat.prompt",
			BlockID:        "blk-u-" + runID,
			BlockKind:      sessionlog.BlockText,
			IdempotencyKey: pluginID + ":" + msgID,
			Payload:        map[string]string{"role": "user", "content": scrubbed, "source": pluginID},
		}); err != nil {
			slog.Debug("append im prompt failed", "sessionId", sessionID, "pluginId", pluginID, "err", err)
		}
	}
	g.submitIMAgentTurn(ctx, sessionID, runID, toolID, text)
	return sessionID, nil
}

func (g *Gateway) submitIMAgentTurn(ctx context.Context, sessionID, runID, toolID, prompt string) {
	if g.cfg.Loop == nil {
		return
	}
	effectivePrompt := g.resetWaveBudgetAndCoalesceWakeups(sessionID, prompt)
	reqSnap := &clefpb.SendPromptRequest{
		SessionId: sessionID,
		Prompt:    prompt,
		ToolId:    toolID,
	}
	parentCtx := context.WithoutCancel(ctx)
	if g.baseCtx != nil {
		parentCtx = g.baseCtx
	}
	g.asyncWG.Go(func() {
		if err := g.cfg.Loop.Submit(parentCtx, sessionID, func(runCtx context.Context) error {
			return g.executeAgentTurn(runCtx, nil, sessionID, runID, toolID, effectivePrompt, reqSnap)
		}); err != nil {
			slog.Debug("im session loop submit ended", "sessionId", sessionID, "runId", runID, "err", err)
		}
	})
}

func (g *Gateway) resolveOrCreateIMSession(ev plugins.IMInboundEvent) (string, string, error) {
	sid := g.lookupExistingIMSession(ev)
	if sid != "" {
		toolID := g.activateSessionReturnRoute(sid, ev.PluginID)
		threadID := fallbackStr(strings.TrimSpace(ev.ThreadID), strings.TrimSpace(ev.MessageID))
		if err := g.bridgeIndex.PutIMRoute(bridgeindex.IMRoute{
			PluginID:  ev.PluginID,
			ChatID:    ev.ChatID,
			ThreadID:  threadID,
			SessionID: sid,
			OwnerID:   strings.TrimSpace(ev.SenderID),
		}); err != nil {
			return "", "", err
		}
		return sid, toolID, nil
	}

	sid = fmt.Sprintf("sess-im-%d", time.Now().UTC().UnixNano())
	toolID := g.defaultIMSessionToolID()
	g.createIMSessionMeta(sid, ev.PluginID, toolID, ev.Text)
	threadID := fallbackStr(strings.TrimSpace(ev.ThreadID), strings.TrimSpace(ev.MessageID))
	if err := g.bridgeIndex.PutIMRoute(bridgeindex.IMRoute{
		PluginID:  ev.PluginID,
		ChatID:    ev.ChatID,
		ThreadID:  threadID,
		SessionID: sid,
		OwnerID:   strings.TrimSpace(ev.SenderID),
	}); err != nil {
		return "", "", err
	}
	return sid, toolID, nil
}

func (g *Gateway) lookupExistingIMSession(ev plugins.IMInboundEvent) string {
	if replyID := strings.TrimSpace(ev.ReplyToMessageID); replyID != "" {
		if origin, ok, err := g.bridgeIndex.GetNotificationOrigin(ev.PluginID, ev.ChatID, replyID); err == nil && ok {
			if g.sessionSnapshot(origin.SessionID) != nil {
				return origin.SessionID
			}
		}
	}
	if threadID := strings.TrimSpace(ev.ThreadID); threadID != "" {
		if route, ok, err := g.bridgeIndex.GetIMRoute(ev.PluginID, ev.ChatID, threadID); err == nil && ok {
			if g.sessionSnapshot(route.SessionID) != nil {
				return route.SessionID
			}
		}
	}
	if route, ok, err := g.bridgeIndex.GetIMRoute(ev.PluginID, ev.ChatID, ""); err == nil && ok {
		if g.sessionSnapshot(route.SessionID) != nil {
			return route.SessionID
		}
	}
	return ""
}

func (g *Gateway) defaultIMSessionToolID() string {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	for _, s := range g.sessionsMeta {
		if t := strings.TrimSpace(s.GetToolId()); t != "" {
			return t
		}
	}
	return "claude"
}

func (g *Gateway) resolveDefaultIMProjectID(pluginID string) string {
	if g.pluginsReg != nil {
		if entry := findPluginEntryByID(g.pluginsReg.List(), pluginID); entry != nil {
			if cfgID := strings.TrimSpace(entry.GetConfigValues()["default_project_id"]); cfgID != "" {
				return cfgID
			}
		}
	}
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	for id, proj := range g.projectsMeta {
		if proj != nil && !proj.GetArchived() && proj.GetExecutionEnv() != clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
			return id
		}
	}
	return ""
}

func (g *Gateway) createIMSessionMeta(sessionID, pluginID, toolID, prompt string) {
	title := strings.TrimSpace(prompt)
	if idx := strings.IndexByte(title, '\n'); idx >= 0 {
		title = strings.TrimSpace(title[:idx])
	}
	if len([]rune(title)) > 48 {
		title = string([]rune(title)[:48])
	}
	sess := &clefpb.Session{
		Id:                  sessionID,
		Title:               fallbackStr(title, "IM Session"),
		ProjectId:           g.resolveDefaultIMProjectID(pluginID),
		SandboxProfileId:    "default",
		ToolId:              fallbackStr(toolID, "claude"),
		PermissionMode:      g.permissionMode,
		Source:              pluginID,
		ReturnRoutePluginId: pluginID,
		ReturnRouteActive:   true,
		UpdatedAt:           time.Now().UTC().Format(time.RFC3339),
	}
	g.stateMu.Lock()
	g.sessionsMeta[sessionID] = sess
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sessionID, sess)
}

func (g *Gateway) activateSessionReturnRoute(sessionID, pluginID string) string {
	g.stateMu.Lock()
	orig, ok := g.sessionsMeta[sessionID]
	var updated *clefpb.Session
	toolID := "claude"
	if ok {
		toolID = fallbackStr(orig.GetToolId(), "claude")
		updated = proto.Clone(orig).(*clefpb.Session)
		updated.ReturnRoutePluginId = pluginID
		updated.ReturnRouteActive = true
		updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		g.sessionsMeta[sessionID] = updated
	}
	g.stateMu.Unlock()
	if updated != nil {
		g.savePersistedState()
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sessionID, updated)
	}
	return toolID
}

func (g *Gateway) deactivateReturnRouteOnLocalTakeover(sessionID string) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return
	}
	g.stateMu.Lock()
	orig, ok := g.sessionsMeta[sid]
	var updated *clefpb.Session
	if ok && orig.GetReturnRouteActive() {
		updated = proto.Clone(orig).(*clefpb.Session)
		updated.ReturnRouteActive = false
		updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		g.sessionsMeta[sid] = updated
	}
	g.stateMu.Unlock()
	if updated != nil {
		g.savePersistedState()
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, updated)
	}
}

func (g *Gateway) maybeDeliverIMSessionBlock(topic clefpb.SyncTopic, op clefpb.SyncDeltaOp, sessionID string, msg proto.Message) {
	if g.pluginMgr == nil || g.bridgeIndex == nil {
		return
	}
	if topic != clefpb.SyncTopic_SYNC_TOPIC_SESSIONS || op != clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED {
		return
	}
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return
	}
	blk, ok := msg.(*clefpb.StreamBlock)
	if !ok || blk == nil || blk.GetStreaming() || blk.GetRole() != clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT {
		return
	}
	content := strings.TrimSpace(blk.GetContent())
	if content == "" {
		return
	}
	g.asyncWG.Go(func() {
		g.deliverAssistantReplyToIM(sid, content)
	})
}

func (g *Gateway) deliverAssistantReplyToIM(sessionID, content string) {
	sess := g.sessionSnapshot(sessionID)
	if sess == nil || !sess.GetReturnRouteActive() {
		return
	}
	pluginID := strings.TrimSpace(sess.GetReturnRoutePluginId())
	if pluginID == "" {
		return
	}
	route, ok, err := g.bridgeIndex.GetIMRouteBySession(sessionID)
	if err != nil || !ok || route.PluginID != pluginID {
		return
	}
	scrubbed := content
	if g.scrubber != nil {
		scrubbed = g.scrubber.ScrubString(content)
	}
	parentCtx := context.Background()
	if g.baseCtx != nil {
		parentCtx = g.baseCtx
	}
	ctx, cancel := context.WithTimeout(parentCtx, 20*time.Second)
	defer cancel()
	sentMsgID, err := g.pluginMgr.DeliverIMReply(ctx, pluginID, plugins.IMDeliveryTarget{
		ChatID:           route.ChatID,
		ThreadID:         route.ThreadID,
		ReplyToMessageID: route.ThreadID,
		SessionID:        sessionID,
	}, scrubbed)
	if err != nil {
		slog.Debug("deliver im reply failed", "sessionId", sessionID, "pluginId", pluginID, "err", err)
		return
	}
	if strings.TrimSpace(sentMsgID) != "" {
		if err := g.bridgeIndex.PutNotificationOrigin(bridgeindex.NotificationOrigin{
			PluginID:  pluginID,
			ChatID:    route.ChatID,
			MessageID: sentMsgID,
			SessionID: sessionID,
			OwnerID:   route.OwnerID,
		}); err != nil {
			slog.Debug("store im notification origin failed", "sessionId", sessionID, "err", err)
		}
	}
}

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
		notifyCtx, cancel := context.WithTimeout(parentCtx, imApprovalNotifyTimeout)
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
	if risk == clefpb.RiskLevel_RISK_LEVEL_CRITICAL || risk == clefpb.RiskLevel_RISK_LEVEL_HIGH {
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

func (g *Gateway) resolveDecisionGateFromIM(projectID, gateID string, ev plugins.IMCardActionEvent) error {
	if g.orch == nil {
		return errors.New("orchestration store is not initialized")
	}
	approved := ev.Decision == "approved"
	resolvedBy := fmt.Sprintf("im:%s:%s", ev.PluginID, fallbackStr(ev.Actor, ev.ChatID))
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
	if g.pluginMgr == nil || !g.pluginMgr.PluginAllowsNonRedlineApproval(ev.PluginID) {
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
	noticeText := formatIMApprovalDecisionNotice(g.locale, ev.Decision, ev.Actor, updated.Channel, ev.Comment)
	g.deliverApprovalWaiter(ev.TargetID, approvalWaitResult{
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

func (g *Gateway) migrateLegacyIMChannels() {
	if g.pluginsReg == nil {
		return
	}
	g.stateMu.Lock()
	legacy := g.legacyIMChannels
	g.legacyIMChannels = nil
	g.stateMu.Unlock()
	if len(legacy) == 0 {
		return
	}
	for _, ch := range legacy {
		g.migrateOneLegacyIMChannel(ch)
	}
	g.savePersistedState()
}

func (g *Gateway) migrateOneLegacyIMChannel(ch legacyIMChannelRecord) {
	pluginID, idKey, secretRef, ok := legacyPluginMapping(ch.Provider)
	if !ok {
		return
	}
	existing := findPluginEntryByID(g.pluginsReg.List(), pluginID)
	if existing == nil {
		return
	}
	wasInstalled := existing.GetInstalled()
	if !wasInstalled {
		if _, err := g.pluginsReg.Install(&clefpb.PluginInstallRequest{
			PluginId:           pluginID,
			ConsentFingerprint: existing.GetPermissionFingerprint(),
		}); err != nil {
			slog.Debug("migrate legacy im install failed", "pluginId", pluginID, "err", err)
			return
		}
	}
	if !wasInstalled || !hasConfiguredLegacyIMField(existing.GetConfigValues(), idKey) {
		cfg := buildMigratedPluginConfig(ch, idKey)
		if _, err := g.pluginsReg.Configure(pluginID, cfg); err != nil {
			slog.Debug("migrate legacy im configure failed", "pluginId", pluginID, "err", err)
		}
		if _, err := g.pluginsReg.Toggle(pluginID, ch.Enabled); err != nil {
			slog.Debug("migrate legacy im toggle failed", "pluginId", pluginID, "err", err)
		}
	}
	g.migrateLegacyIMSecret(secretRef, ch.CredentialKeyRef)
}

func (g *Gateway) migrateLegacyIMSecret(targetRef, legacyRef string) {
	cleanLegacy := strings.TrimSpace(legacyRef)
	if targetRef == "" || cleanLegacy == "" {
		return
	}
	sec, found := g.secrets.Get(cleanLegacy)
	if !found || strings.TrimSpace(sec) == "" {
		return
	}
	if _, hasTarget := g.secrets.Get(targetRef); !hasTarget {
		g.PersistHostSecrets(map[string]string{targetRef: sec}, nil)
	}
}

func hasConfiguredLegacyIMField(vals map[string]string, idKey string) bool {
	if idKey != "" && strings.TrimSpace(vals[idKey]) != "" {
		return true
	}
	return strings.TrimSpace(vals["default_chat_id"]) != ""
}

func legacyPluginMapping(provider string) (pluginID, idKey, secretRef string, ok bool) {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "feishu":
		return "solir.feishu", "app_id", "solir.plugin.feishu.app_secret", true
	case "slack":
		return "solir.slack", "", "solir.plugin.slack.bot_token", true
	case "dingtalk":
		return "solir.dingtalk", "client_id", "solir.plugin.dingtalk.client_secret", true
	default:
		return "", "", "", false
	}
}

func buildMigratedPluginConfig(ch legacyIMChannelRecord, idKey string) map[string]string {
	cfg := make(map[string]string)
	if idKey != "" && strings.TrimSpace(ch.AppID) != "" {
		cfg[idKey] = strings.TrimSpace(ch.AppID)
	}
	if strings.TrimSpace(ch.DefaultChatID) != "" {
		cfg["default_chat_id"] = strings.TrimSpace(ch.DefaultChatID)
	}
	if ch.AllowNonRedlineApproval {
		cfg["allow_non_redline_approval"] = "true"
	}
	return cfg
}

func findPluginEntryByID(entries []*clefpb.PluginEntry, id string) *clefpb.PluginEntry {
	for _, entry := range entries {
		if entry != nil && entry.GetId() == id {
			return entry
		}
	}
	return nil
}
