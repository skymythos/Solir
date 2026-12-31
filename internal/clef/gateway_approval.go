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
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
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

func (g *Gateway) approvalRoute(conn *peerConn, kind clefpb.ApprovalKind) approvalRoute {
	if conn == nil && kind == clefpb.ApprovalKind_APPROVAL_KIND_DOMAIN_ACCESS {
		if route := g.peers.Domain(); route.Desktop.IsDesktop() {
			return route
		}
	}
	if conn == nil {
		conn = g.anyActivePeer()
	}
	route := approvalRoute{Conn: conn}
	if conn != nil && conn.peer.IsDesktop() {
		route.Desktop = conn.peer
	}
	return route
}

func (g *Gateway) hasApprovalRoute(route approvalRoute, req *clefpb.ApprovalRequest) bool {
	if route.Conn != nil || route.Desktop.DevicePubKeyHex != "" {
		return true
	}
	return !isApprovalRequestRedline(req) && g.hasInteractiveIMApprovalPlugin()
}

func (g *Gateway) requestApproval(ctx context.Context, conn *peerConn, req *clefpb.ApprovalRequest, runtime, operation string, scope ...string) (*clefpb.ApprovalReply, string, error) {
	if !g.asyncWG.Begin() {
		return nil, "", errRuntimeDraining
	}
	defer g.asyncWG.End()
	if err := ctx.Err(); err != nil {
		return nil, "", err
	}
	if err := g.checkApprovalPermissionHook(ctx, req); err != nil {
		return nil, "", err
	}
	route := g.approvalRoute(conn, req.GetKind())
	conn = route.Conn
	if !g.hasApprovalRoute(route, req) {
		return nil, "", errors.New("no active client connected to authorize approval")
	}
	if g.cfg.Trust == nil {
		return nil, "", errors.New("trust authority not initialized")
	}
	var rule auth.TrustLedgerEntry
	if run, ok := ctx.Value(agentRunKey{}).(agentRun); !ok || run.run == "" && run.mode != auth.AgentAsk {
		rule = g.approvalRule(conn, req, runtime, operation, scope)
	}
	req.AllowRememberForProject = rule.ID != ""
	if conn != nil && rule.Status == auth.TrustStatusTrusted {
		scope := clefpb.GrantScope_GRANT_SCOPE_PROJECT
		g.recordApproval(projection.BuildApprovalRecord(req, conn.peer.Transport, clefpb.ApprovalStatus_APPROVAL_STATUS_APPROVED, scope, ""))
		return &clefpb.ApprovalReply{ApprovalId: req.GetApprovalId(), GrantScope: scope}, "", nil
	}
	return g.issueApproval(ctx, route, req, rule)
}

func (g *Gateway) issueApproval(ctx context.Context, route approvalRoute, req *clefpb.ApprovalRequest, rule auth.TrustLedgerEntry) (*clefpb.ApprovalReply, string, error) {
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

	channel := fallbackStr(route.Desktop.Transport, "im")
	if route.Conn != nil {
		channel = route.Conn.peer.Transport
	}
	waiterCh := g.approvalWaiters.Register(req.GetApprovalId())
	defer g.approvalWaiters.Remove(req.GetApprovalId())

	g.recordApproval(projection.BuildApprovalRecord(req, channel, clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING, clefpb.GrantScope_GRANT_SCOPE_UNSPECIFIED, ""))
	g.notifyIMApprovalAsync(req)

	resolved := false
	defer func() {
		if !resolved {
			g.recordApproval(projection.BuildApprovalRecord(req, channel, clefpb.ApprovalStatus_APPROVAL_STATUS_REJECTED, clefpb.GrantScope_GRANT_SCOPE_DENY, ""))
		}
	}()
	approvalCtx, cancel := approvalContext(ctx, exp)
	defer cancel()
	result := g.awaitApproval(approvalCtx, route, req, waiterCh)
	if err := g.commitApproval(ctx, req, channel, rule, result); err != nil {
		return nil, "", err
	}
	resolved = true
	return result.reply, result.stamp, nil
}

func (g *Gateway) commitApproval(ctx context.Context, req *clefpb.ApprovalRequest, channel string, rule auth.TrustLedgerEntry, result approvalWaitResult) error {
	reply, stamp, err := result.reply, result.stamp, result.err
	if err != nil {
		return err
	}
	if run, ok := ctx.Value(agentRunKey{}).(agentRun); ok && run.run != "" && req.GetKind() == clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION {
		g.launchMu.Lock()
		defer g.launchMu.Unlock()
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := g.checkRunPermission(run, req.GetSessionId()); err != nil {
			return err
		}
	}
	if reply.GetGrantScope() == clefpb.GrantScope_GRANT_SCOPE_PROJECT {
		if _, err := g.trustLedger.SetTrust(rule.ID, rule.Kind, rule.SubjectPath, rule.ContentSHA256, true, rule.Capabilities); err != nil {
			return err
		}
	}
	status := projection.ApprovalStatusForGrant(reply.GetGrantScope())
	g.recordApproval(projection.BuildApprovalRecord(req, channel, status, reply.GetGrantScope(), stamp))
	return nil
}

func (g *Gateway) checkTurnApproval(ctx context.Context, req *clefpb.ApprovalRequest, replyBytes []byte, deviceKey string) (*clefpb.ApprovalReply, string, error) {
	if err := ctx.Err(); err != nil {
		return nil, "", err
	}
	var reply clefpb.ApprovalReply
	if err := proto.Unmarshal(replyBytes, &reply); err != nil {
		return nil, "", fmt.Errorf("invalid approval reply: %w", err)
	}
	if deviceKey != "" && reply.GetPublicKeyHex() != deviceKey {
		return nil, "", errors.New("approval signer does not match desktop identity")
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

func (g *Gateway) acquireDomainElevationGate(ctx context.Context, projectID, host string) (func(), error) {
	return g.domainGates.Acquire(ctx, projectID, host)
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

func (g *Gateway) activeOrResidentRuntime(toolID, projectID string) bool {
	if g.activeRuntime(toolID, projectID) {
		return true
	}
	return g.adapters != nil && g.adapters.HasResidentWorker(toolID)
}

func (g *Gateway) isRememberedDomainTrusted(host, projectID string) bool {
	conn := g.anyActivePeer()
	if conn == nil {
		return false
	}
	rule := g.approvalRule(conn, projection.DomainAccessApprovalRequest("", projectID, host), "sandbox", "domain", nil)
	return rule.Status == auth.TrustStatusTrusted
}

func (g *Gateway) shouldSuppressOptionalDomainPrompt(host, projectID string) bool {
	tool := adapters.BackgroundAssetRuntime(host)
	return tool != "" && g.activeOrResidentRuntime(tool, projectID)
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
	reply, _, err := g.requestApproval(ctx, nil, projection.DomainAccessApprovalRequest(approvalID, projectID, host), "sandbox", "domain")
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

func (g *Gateway) awaitApproval(approvalCtx context.Context, route approvalRoute, req *clefpb.ApprovalRequest, waiterCh <-chan approvalWaitResult) approvalWaitResult {
	type clientResponse struct {
		raw []byte
		err error
	}
	clientCh := make(chan clientResponse, 1)
	if route.Conn != nil || route.Desktop.DevicePubKeyHex != "" {
		go func() {
			raw, err := g.peers.Call(approvalCtx, route, func(conn *peerConn) ([]byte, error) {
				return g.callClient(approvalCtx, conn, clefpb.ClefOp_CLEF_OP_APPROVAL_REQUEST, req)
			})
			clientCh <- clientResponse{raw: raw, err: err}
		}()
	}
	select {
	case <-approvalCtx.Done():
		return approvalWaitResult{err: approvalCtx.Err()}
	case result := <-waiterCh:
		if err := approvalCtx.Err(); err != nil {
			return approvalWaitResult{err: err}
		}
		return result
	case res := <-clientCh:
		if res.err != nil {
			return approvalWaitResult{err: res.err}
		}
		reply, stamp, err := g.checkTurnApproval(approvalCtx, req, res.raw, route.Desktop.DevicePubKeyHex)
		return approvalWaitResult{reply: reply, stamp: stamp, err: err}
	}
}
