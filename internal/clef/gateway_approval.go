package clef

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const approvalNonceLifetime = 3 * time.Minute

type approvalWaitResult struct {
	reply *clefpb.ApprovalReply
	stamp string
	err   error
}

func (g *Gateway) checkApprovalPermissionHook(ctx context.Context, req *clefpb.ApprovalRequest) error {
	if hasPermissionHookDispatched(ctx) || req == nil {
		return nil
	}
	matchTarget := fallbackStr(req.GetTargetResource(), req.GetKind().String())
	blocked, reason := g.dispatchHook(
		ctx,
		req.GetProjectId(),
		req.GetSessionId(),
		clefpb.HookEventKind_HOOK_EVENT_KIND_PERMISSION_REQUEST,
		matchTarget,
		map[string]any{
			"approvalId":     req.GetApprovalId(),
			"runId":          req.GetRunId(),
			"kind":           req.GetKind().String(),
			"riskLevel":      req.GetRiskLevel().String(),
			"targetResource": req.GetTargetResource(),
			"impactScope":    req.GetImpactScope(),
		},
	)
	if blocked {
		return fmt.Errorf("approval rejected: %s", reason)
	}
	return nil
}

func (g *Gateway) registerApprovalWaiter(approvalID string) chan approvalWaitResult {
	ch := make(chan approvalWaitResult, 1)
	g.approvalWaitersMu.Lock()
	if g.approvalWaiters == nil {
		g.approvalWaiters = make(map[string]chan approvalWaitResult)
	}
	g.approvalWaiters[approvalID] = ch
	g.approvalWaitersMu.Unlock()
	return ch
}

func (g *Gateway) removeApprovalWaiter(approvalID string) {
	g.approvalWaitersMu.Lock()
	delete(g.approvalWaiters, approvalID)
	g.approvalWaitersMu.Unlock()
}

func (g *Gateway) deliverApprovalWaiter(approvalID string, res approvalWaitResult) bool {
	g.approvalWaitersMu.Lock()
	ch, ok := g.approvalWaiters[approvalID]
	if ok {
		delete(g.approvalWaiters, approvalID)
	}
	g.approvalWaitersMu.Unlock()
	if !ok {
		return false
	}
	select {
	case ch <- res:
	default:
	}
	return true
}

func (g *Gateway) hasInteractiveIMApprovalPlugin() bool {
	if g.pluginMgr == nil {
		return false
	}
	return slices.ContainsFunc([]string{"solir.feishu", "solir.slack", "solir.dingtalk"}, g.pluginMgr.PluginAllowsNonRedlineApproval)
}

func (g *Gateway) RequestApproval(
	ctx context.Context,
	conn *peerConn,
	req *clefpb.ApprovalRequest,
) (*clefpb.ApprovalReply, string, error) {
	return g.requestApproval(ctx, conn, req, "", "")
}

func (g *Gateway) requestApproval(ctx context.Context, conn *peerConn, req *clefpb.ApprovalRequest, runtime, operation string, scope ...string) (*clefpb.ApprovalReply, string, error) {
	if err := ctx.Err(); err != nil {
		return nil, "", err
	}
	if err := g.checkApprovalPermissionHook(ctx, req); err != nil {
		return nil, "", err
	}
	if conn == nil {
		conn = g.anyActivePeer()
	}
	if conn == nil && (isApprovalRequestRedline(req) || !g.hasInteractiveIMApprovalPlugin()) {
		return nil, "", errors.New("no active client connected to authorize approval")
	}
	if g.cfg.Trust == nil {
		return nil, "", errors.New("trust authority not initialized")
	}
	var rule auth.TrustLedgerEntry
	if run, ok := ctx.Value(agentRunKey{}).(agentRun); !ok || run.mode != auth.AgentAsk {
		rule = g.approvalRule(conn, req, runtime, operation, scope)
	}
	req.AllowRememberForProject = rule.ID != ""
	if conn != nil && rule.Status == auth.TrustStatusTrusted {
		scope := clefpb.GrantScope_GRANT_SCOPE_PROJECT
		g.recordApproval(buildApprovalRecord(req, conn.peer.Transport, clefpb.ApprovalStatus_APPROVAL_STATUS_APPROVED, scope, ""))
		return &clefpb.ApprovalReply{ApprovalId: req.GetApprovalId(), GrantScope: scope}, "", nil
	}
	return g.issueApproval(ctx, conn, req, rule)
}

func (g *Gateway) issueApproval(ctx context.Context, conn *peerConn, req *clefpb.ApprovalRequest, rule auth.TrustLedgerEntry) (*clefpb.ApprovalReply, string, error) {
	nonce, exp, err := g.cfg.Trust.IssueNonce(approvalNonceLifetime)
	if err != nil {
		return nil, "", err
	}
	req.Nonce = nonce
	req.ExpiresAtUnix = exp.Unix()
	if req.ChallengeHash == "" {
		sum := sha256.Sum256([]byte(req.GetApprovalId() + "|" + req.GetTargetResource() + "|" + req.GetImpactScope() + "|" + rule.ID))
		req.ChallengeHash = hex.EncodeToString(sum[:])
	}

	channel := "im"
	if conn != nil {
		channel = conn.peer.Transport
	}
	waiterCh := g.registerApprovalWaiter(req.GetApprovalId())
	defer g.removeApprovalWaiter(req.GetApprovalId())

	g.recordApproval(buildApprovalRecord(req, channel, clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING, clefpb.GrantScope_GRANT_SCOPE_UNSPECIFIED, ""))
	g.notifyIMApprovalAsync(req)

	resolved := false
	defer func() {
		if !resolved {
			g.recordApproval(buildApprovalRecord(req, channel, clefpb.ApprovalStatus_APPROVAL_STATUS_REJECTED, clefpb.GrantScope_GRANT_SCOPE_DENY, ""))
		}
	}()
	approvalCtx, cancel := approvalContext(ctx, exp)
	defer cancel()
	result := g.awaitApproval(approvalCtx, conn, req, waiterCh)
	reply, stamp, err := result.reply, result.stamp, result.err
	if err != nil {
		return nil, "", err
	}
	if reply.GetGrantScope() == clefpb.GrantScope_GRANT_SCOPE_PROJECT {
		if _, err := g.trustLedger.SetTrust(rule.ID, rule.Kind, rule.SubjectPath, rule.ContentSHA256, true, rule.Capabilities); err != nil {
			return nil, "", err
		}
	}
	resolved = true
	status := approvalStatusForGrant(reply.GetGrantScope())
	g.recordApproval(buildApprovalRecord(req, channel, status, reply.GetGrantScope(), stamp))
	return reply, stamp, nil
}

func (g *Gateway) checkTurnApproval(ctx context.Context, req *clefpb.ApprovalRequest, replyBytes []byte) (*clefpb.ApprovalReply, string, error) {
	if err := ctx.Err(); err != nil {
		return nil, "", err
	}
	var reply clefpb.ApprovalReply
	if err := proto.Unmarshal(replyBytes, &reply); err != nil {
		return nil, "", fmt.Errorf("invalid approval reply: %w", err)
	}
	scope := reply.GetGrantScope()
	allowed := scope == clefpb.GrantScope_GRANT_SCOPE_ONCE || scope == clefpb.GrantScope_GRANT_SCOPE_DENY || (req.GetAllowRememberForProject() && scope == clefpb.GrantScope_GRANT_SCOPE_PROJECT)
	if reply.GetApprovalId() != req.GetApprovalId() || !allowed {
		return nil, "", errors.New("approval must match the pending request and allowed scope")
	}
	stamp, err := g.cfg.Trust.VerifyAndStampApproval(
		reply.GetPublicKeyHex(),
		req.GetChallengeHash(),
		req.GetNonce(),
		projection.GrantScopeName(reply.GetGrantScope()),
		reply.GetSignatureHex(),
	)
	if err != nil {
		return nil, "", fmt.Errorf("INV-09 approval verification rejected: %w", err)
	}

	return &reply, stamp, nil
}

func approvalStatusForGrant(scope clefpb.GrantScope) clefpb.ApprovalStatus {
	if scope != clefpb.GrantScope_GRANT_SCOPE_DENY && scope != clefpb.GrantScope_GRANT_SCOPE_UNSPECIFIED {
		return clefpb.ApprovalStatus_APPROVAL_STATUS_APPROVED
	}
	return clefpb.ApprovalStatus_APPROVAL_STATUS_REJECTED
}

func buildApprovalRecord(
	req *clefpb.ApprovalRequest,
	channel string,
	status clefpb.ApprovalStatus,
	grantScope clefpb.GrantScope,
	stamp string,
) *clefpb.ApprovalRecord {
	return &clefpb.ApprovalRecord{
		ApprovalId:     req.GetApprovalId(),
		RunId:          req.GetRunId(),
		SessionId:      req.GetSessionId(),
		ProjectId:      req.GetProjectId(),
		Kind:           req.GetKind(),
		RiskLevel:      req.GetRiskLevel(),
		Title:          req.GetTargetResource(),
		Action:         req.GetTargetResource(),
		ImpactScope:    req.GetImpactScope(),
		Channel:        channel,
		Status:         status,
		GrantScope:     grantScope,
		ServerStampHex: stamp,
		CreatedAt:      time.Now().UTC().Format(time.RFC3339),
	}
}

type domainElevationGate struct {
	ch   chan struct{}
	refs int
}

func (g *Gateway) acquireDomainElevationGate(ctx context.Context, projectID, host string) (func(), error) {
	key := projectID + "\x00" + host
	g.domainGatesMu.Lock()
	if g.domainGates == nil {
		g.domainGates = make(map[string]*domainElevationGate)
	}
	gate := g.domainGates[key]
	if gate == nil {
		gate = &domainElevationGate{ch: make(chan struct{}, 1)}
		g.domainGates[key] = gate
	}
	gate.refs++
	g.domainGatesMu.Unlock()

	select {
	case gate.ch <- struct{}{}:
		return func() {
			<-gate.ch
			g.releaseDomainElevationGateRef(key, gate)
		}, nil
	case <-ctx.Done():
		g.releaseDomainElevationGateRef(key, gate)
		return nil, ctx.Err()
	}
}

func (g *Gateway) releaseDomainElevationGateRef(key string, gate *domainElevationGate) {
	g.domainGatesMu.Lock()
	defer g.domainGatesMu.Unlock()
	gate.refs--
	if gate.refs <= 0 && g.domainGates[key] == gate {
		delete(g.domainGates, key)
	}
}

func (g *Gateway) activeRuntime(toolID, projectID string) bool {
	g.runStateMu.RLock()
	running := map[string]string{}
	for id, activity := range g.sessionActivity {
		if activity.runID != "" {
			running[id] = activity.tool
		}
	}
	g.runStateMu.RUnlock()
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	for id, tool := range running {
		sess := g.sessionsMeta[id]
		if fallbackStr(tool, sess.GetToolId()) == toolID && (projectID == "" || sess.GetProjectId() == projectID) {
			return true
		}
	}
	return false
}

func (g *Gateway) activeAntigravity(projectID string) bool {
	return g.activeRuntime("agy", projectID)
}

func (g *Gateway) activeOrResidentRuntime(toolID, projectID string) bool {
	if g.activeRuntime(toolID, projectID) {
		return true
	}
	return g.adapters != nil && g.adapters.HasResidentWorker(toolID)
}

func isCodexBackgroundAssetHost(rawHost string) bool {
	host := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(rawHost)), ".")
	region, ok := strings.CutPrefix(host, "sdmntpr")
	if !ok {
		return false
	}
	region, ok = strings.CutSuffix(region, ".oaiusercontent.com")
	if !ok || region == "" || strings.Contains(region, ".") {
		return false
	}
	for i := range len(region) {
		ch := region[i]
		isLower := ch >= 'a' && ch <= 'z'
		isDigit := ch >= '0' && ch <= '9'
		if !isLower && !isDigit && ch != '-' {
			return false
		}
	}
	return true
}

func domainAccessApprovalRequest(approvalID, projectID, host string) *clefpb.ApprovalRequest {
	return &clefpb.ApprovalRequest{
		ApprovalId:     approvalID,
		ProjectId:      projectID,
		Kind:           clefpb.ApprovalKind_APPROVAL_KIND_DOMAIN_ACCESS,
		RiskLevel:      clefpb.RiskLevel_RISK_LEVEL_CRITICAL,
		TargetResource: host,
		ImpactScope:    "Network access",
	}
}

func (g *Gateway) isRememberedDomainTrusted(host, projectID string) bool {
	conn := g.anyActivePeer()
	if conn == nil {
		return false
	}
	rule := g.approvalRule(conn, domainAccessApprovalRequest("", projectID, host), "sandbox", "domain", nil)
	return rule.Status == auth.TrustStatusTrusted
}

func (g *Gateway) shouldSuppressOptionalDomainPrompt(host, projectID string) bool {
	if host == "lh3.googleusercontent.com" {
		return g.activeOrResidentRuntime("agy", projectID)
	}
	if isCodexBackgroundAssetHost(host) {
		return g.activeOrResidentRuntime("codex", projectID)
	}
	return false
}

func (g *Gateway) handleDomainElevation(ctx context.Context, rawHost, projectID string) (sandbox.GrantScope, error) {
	host := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(rawHost)), ".")
	if g.shouldSuppressOptionalDomainPrompt(host, projectID) && !g.isRememberedDomainTrusted(host, projectID) {
		return sandbox.ScopeDeny, nil
	}
	releaseGate, err := g.acquireDomainElevationGate(ctx, projectID, host)
	if err != nil {
		return sandbox.ScopeDeny, err
	}
	defer releaseGate()
	if g.cfg.Policy != nil && g.cfg.Policy.IsDomainAllowed(host, projectID) {
		return sandbox.ScopeOnce, nil
	}
	receipt, decision := g.evaluateGuardianDecision(auth.GuardianActionInput{
		ProjectID:      projectID,
		ActionKind:     "network_elevation",
		TargetResource: host,
		Transport:      peerTransportName(g.anyActivePeer()),
	})
	if decision == auth.GuardianDeny {
		return sandbox.ScopeDeny, fmt.Errorf("guardian denied outbound access to %s: %s", host, receipt.Rationale)
	}
	if g.shouldSuppressOptionalDomainPrompt(host, projectID) && !g.isRememberedDomainTrusted(host, projectID) {
		return sandbox.ScopeDeny, nil
	}
	approvalID := fmt.Sprintf("ap-dom-%d-%d", time.Now().UnixNano(), g.reqSeq.Add(1))
	reply, _, err := g.requestApproval(ctx, nil, domainAccessApprovalRequest(approvalID, projectID, host), "sandbox", "domain")
	if err != nil {
		return sandbox.ScopeDeny, err
	}
	if reply.GetGrantScope() == clefpb.GrantScope_GRANT_SCOPE_PROJECT {
		return sandbox.ScopeOnce, nil
	}
	return projection.GrantScope(reply.GetGrantScope()), nil
}

func (g *Gateway) recordApproval(rec *clefpb.ApprovalRecord) {
	if rec == nil {
		return
	}
	g.stateMu.Lock()
	g.approvals[rec.GetApprovalId()] = rec
	g.stateMu.Unlock()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_APPROVALS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_APPROVAL_UPDATED, rec.GetSessionId(), rec)
	g.syncApprovalToSessionAndParent(rec)
}

func (g *Gateway) hasPendingApprovalForSessionLocked(sessionID string) bool {
	for _, ap := range g.approvals {
		if ap != nil && ap.GetSessionId() == sessionID && ap.GetStatus() == clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING {
			return true
		}
	}
	return false
}

func (g *Gateway) syncApprovalRunStatus(sessionID, runID string, status clefpb.ApprovalStatus, hasPending bool) {
	g.runStateMu.Lock()
	defer g.runStateMu.Unlock()
	a := g.sessionActivity[sessionID]
	if a.runID != runID || a.status == runStopping || a.status == runFinishing || a.status == runUnknown {
		return
	}
	if status == clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING {
		a.status = runWaitingApproval
	}
	if !hasPending && a.status == runWaitingApproval {
		a.status = sessionlog.RunRunning
	}
	g.sessionActivity[sessionID] = a
}

func (g *Gateway) syncApprovalToSessionAndParent(rec *clefpb.ApprovalRecord) {
	sid := strings.TrimSpace(rec.GetSessionId())
	if sid == "" {
		return
	}
	g.stateMu.Lock()
	hasPending := g.hasPendingApprovalForSessionLocked(sid)
	var updated *clefpb.Session
	var parentID, childTitle string
	if orig := g.sessionsMeta[sid]; orig != nil {
		parentID = strings.TrimSpace(orig.GetParentSessionId())
		childTitle = fallbackStr(orig.GetTitle(), sid)
		if orig.GetPendingApproval() != hasPending {
			updated = proto.CloneOf(orig)
			updated.PendingApproval = hasPending
			updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
			g.sessionsMeta[sid] = updated
		}
	}
	g.stateMu.Unlock()

	g.syncApprovalRunStatus(sid, rec.GetRunId(), rec.GetStatus(), hasPending)
	if updated != nil {
		g.savePersistedState()
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, g.sessionSnapshot(sid))
	}
	if rec.GetStatus() == clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING && parentID != "" {
		scope := fallbackStr(rec.GetImpactScope(), rec.GetAction())
		notice := fmt.Sprintf("Thread %q (%s) requires approval: %s", childTitle, sid, scope)
		g.publishSystemNotice(parentID, "ap-"+rec.GetApprovalId(), notice, false)
	}
}

func (g *Gateway) awaitApproval(approvalCtx context.Context, conn *peerConn, req *clefpb.ApprovalRequest, waiterCh <-chan approvalWaitResult) approvalWaitResult {
	clientCh := make(chan approvalWaitResult, 1)
	if conn != nil {
		go func() {
			raw, err := g.callClient(approvalCtx, conn, clefpb.ClefOp_CLEF_OP_APPROVAL_REQUEST, req)
			if err != nil {
				clientCh <- approvalWaitResult{err: err}
				return
			}
			reply, stamp, err := g.checkTurnApproval(approvalCtx, req, raw)
			clientCh <- approvalWaitResult{reply: reply, stamp: stamp, err: err}
		}()
	}
	var result approvalWaitResult
	select {
	case <-approvalCtx.Done():
		return approvalWaitResult{err: approvalCtx.Err()}
	case result = <-waiterCh:
	case result = <-clientCh:
	}
	return result
}
