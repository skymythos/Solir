package clef

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) registerOrchestrationHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_STEER] = g.opSessionSteer
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_UPSERT] = g.opSessionQueueUpsert
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_LIST] = g.opSessionQueueList
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_SET_PINNED] = g.opSessionSetPinned
	g.handlers[clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_GET] = g.opOrchestrationDagGet
	g.handlers[clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_DISPATCH] = g.opOrchestrationDagDispatch
	g.handlers[clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_CREATE] = g.opOrchestrationGateCreate
	g.handlers[clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_RESOLVE] = g.opOrchestrationGateResolve
	g.handlers[clefpb.ClefOp_CLEF_OP_TRUST_LEDGER_LIST] = g.opTrustLedgerList
	g.handlers[clefpb.ClefOp_CLEF_OP_TRUST_LEDGER_SET] = g.opTrustLedgerSet
	g.handlers[clefpb.ClefOp_CLEF_OP_AUDIT_RECEIPTS_LIST] = g.opAuditReceiptsList
	g.handlers[clefpb.ClefOp_CLEF_OP_GUARDIAN_SET_POLICY] = g.opGuardianSetPolicy
	g.handlers[clefpb.ClefOp_CLEF_OP_GUARDIAN_OVERRIDE] = g.opGuardianOverride
}

func (g *Gateway) initStageASubsystems() error {
	if g.orch == nil {
		g.orch = NewOrchestrationStore()
	}
	g.adapters = adapters.NewRouter(g.cfg.Driver)
	if err := g.initStageATrustSubsystems(); err != nil {
		return err
	}
	relay, err := sandbox.StartToolRelay(sandbox.RelayConfig{
		ResolveSecret: g.secrets.Get,
		ScrubBytes:    g.scrubber.ScrubBytes,
	})
	if err != nil {
		return err
	}
	g.relay = relay
	return nil
}

func (g *Gateway) initStageATrustSubsystems() error {
	if g.cfg.SolirHome == "" {
		return nil
	}
	ledger, err := auth.OpenTrustLedger(g.cfg.SolirHome)
	if err != nil {
		return err
	}
	g.trustLedger = ledger
	if g.cfg.Trust == nil {
		return nil
	}
	guard, err := auth.OpenGuardian(g.cfg.SolirHome, g.cfg.Trust)
	if err != nil {
		return err
	}
	g.guardian = guard
	return nil
}

func (g *Gateway) closeStageASubsystems() {
	if g.adapters != nil {
		if err := g.adapters.Close(); err != nil {
			slog.Debug("adapter router close error", "err", err)
		}
	}
	if g.relay != nil {
		if err := g.relay.Close(); err != nil {
			slog.Debug("tool relay close error", "err", err)
		}
	}
}

func (g *Gateway) ToolRelay() *sandbox.ToolRelay {
	return g.relay
}

func (g *Gateway) TrustLedger() *auth.TrustLedger {
	return g.trustLedger
}

func (g *Gateway) Guardian() *auth.Guardian {
	return g.guardian
}

func (g *Gateway) Orchestration() *OrchestrationStore {
	return g.orch
}

func (g *Gateway) Adapters() *adapters.Router {
	return g.adapters
}

func (g *Gateway) recordGuardianEvaluation(in auth.GuardianActionInput) (auth.AuditReceipt, bool) {
	receipt, _, ok := g.evaluateGuardianWithStatus(in)
	return receipt, ok
}

func (g *Gateway) evaluateGuardianDecision(in auth.GuardianActionInput) (auth.AuditReceipt, auth.GuardianDecisionKind) {
	receipt, decision, ok := g.evaluateGuardianWithStatus(in)
	if !ok {
		return receipt, auth.GuardianEscalateHuman
	}
	return receipt, decision
}

func (g *Gateway) evaluateGuardianWithStatus(in auth.GuardianActionInput) (auth.AuditReceipt, auth.GuardianDecisionKind, bool) {
	if g.guardian == nil {
		return auth.AuditReceipt{}, auth.GuardianEscalateHuman, false
	}
	receipt, err := g.guardian.Evaluate(in)
	if err != nil {
		slog.Debug("guardian evaluate failed", "actionKind", in.ActionKind, "err", err)
		return auth.AuditReceipt{}, auth.GuardianEscalateHuman, false
	}
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_AUDIT_RECORDED,
		receipt.SessionID,
		auditReceiptToPB(receipt),
	)
	return receipt, receipt.Decision, true
}

func (g *Gateway) evaluateAgentPTYWriteStdin(ctx context.Context, info sandbox.PtySessionInfo, data []byte) error {
	policyErr := sandbox.DefaultAgentWriteStdinPolicy(info, data)
	if errors.Is(policyErr, sandbox.ErrPTYWriteNULBytes) || errors.Is(policyErr, sandbox.ErrPTYWriteNonSandboxed) {
		return policyErr
	}
	scrubbedInput := g.scrubber.ScrubString(strings.TrimSpace(string(data)))
	receipt, decision := g.evaluateGuardianDecision(auth.GuardianActionInput{
		SessionID:      info.SessionID,
		ProjectID:      info.ProjectID,
		ActionKind:     "pty_write_stdin",
		TargetResource: "pty:" + info.SessionID,
		Command:        scrubbedInput,
		Transport:      peerTransportName(g.anyActivePeer()),
		Destructive:    policyErr != nil,
	})
	if decision == auth.GuardianDeny {
		return fmt.Errorf("%w: guardian denied (%s)", sandbox.ErrPTYWriteApprovalRequired, receipt.Rationale)
	}
	if decision == auth.GuardianAllowLowRisk {
		return nil
	}
	reply, _, err := g.RequestApproval(ctx, nil, &clefpb.ApprovalRequest{
		ApprovalId:              fmt.Sprintf("ap-pty-%s-%d", info.SessionID, time.Now().UTC().UnixNano()),
		SessionId:               info.SessionID,
		ProjectId:               info.ProjectID,
		Kind:                    clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:               clefpb.RiskLevel_RISK_LEVEL_CRITICAL,
		TargetResource:          "pty:" + info.SessionID,
		ImpactScope:             scrubbedInput,
		AllowRememberForProject: false,
	})
	if err != nil {
		return fmt.Errorf("%w: %w", sandbox.ErrPTYWriteApprovalRequired, err)
	}
	scope := reply.GetGrantScope()
	if scope == clefpb.GrantScope_GRANT_SCOPE_ONCE || scope == clefpb.GrantScope_GRANT_SCOPE_PROJECT {
		return nil
	}
	return sandbox.ErrPTYWriteApprovalRequired
}

func (g *Gateway) opSessionSteer(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SessionSteerRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	prompt := strings.TrimSpace(in.GetPrompt())
	if sid == "" || prompt == "" {
		return nil, errors.New("session_id and prompt are required")
	}
	if g.adapters != nil {
		if err := g.adapters.Steer(sid, prompt); err == nil {
			return &clefpb.SessionSteerResponse{Delivered: true}, nil
		}
	}
	items, err := g.orch.MutateQueue(&clefpb.SessionQueueUpsertRequest{
		SessionId: sid,
		Mutation:  clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE,
		Prompt:    prompt,
	})
	if err != nil {
		return nil, err
	}
	resp := &clefpb.SessionQueueListResponse{SessionId: sid, Items: items}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_QUEUE_UPDATED, sid, resp)
	var itemID string
	if len(items) > 0 {
		itemID = items[len(items)-1].GetId()
	}
	return &clefpb.SessionSteerResponse{
		Delivered:     false,
		QueuedInstead: true,
		QueueItemId:   itemID,
	}, nil
}

func (g *Gateway) opSessionQueueUpsert(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SessionQueueUpsertRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	items, err := g.orch.MutateQueue(&in)
	if err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	resp := &clefpb.SessionQueueListResponse{SessionId: sid, Items: items}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_QUEUE_UPDATED, sid, resp)
	return resp, nil
}

func (g *Gateway) opSessionQueueList(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SessionQueueListRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	if sid == "" {
		return nil, errors.New("session_id is required")
	}
	return &clefpb.SessionQueueListResponse{
		SessionId: sid,
		Items:     g.orch.ListQueue(sid),
	}, nil
}

func (g *Gateway) opSessionSetPinned(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetSessionPinnedRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	if sid == "" {
		return nil, errors.New("session_id is required")
	}
	g.stateMu.Lock()
	orig, ok := g.sessionsMeta[sid]
	var sess *clefpb.Session
	if ok {
		sess = proto.Clone(orig).(*clefpb.Session)
		sess.Pinned = in.GetPinned()
		sess.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		g.sessionsMeta[sid] = sess
	}
	g.stateMu.Unlock()
	if !ok {
		return nil, fmt.Errorf("session %q not found", sid)
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, sess)
	return sess, nil
}

func (g *Gateway) opOrchestrationDagGet(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.DagGetRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid := strings.TrimSpace(in.GetProjectId())
	if pid == "" {
		return nil, errors.New("project_id is required")
	}
	return g.orch.GetDAG(pid), nil
}

func (g *Gateway) opOrchestrationDagDispatch(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.DagDispatchRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid := strings.TrimSpace(in.GetProjectId())
	if pid == "" {
		return nil, errors.New("project_id is required")
	}
	dispatchReq := proto.Clone(&in).(*clefpb.DagDispatchRequest)
	if proj := g.projectSnapshot(pid); proj != nil && proj.GetIsGitRepo() {
		dispatchReq.UseWorktree = true
	}
	baseCommit, drifted := g.detectProjectWorktreeDrift(ctx, pid)
	resp, snap, err := g.orch.DispatchTask(dispatchReq, "", baseCommit, drifted)
	if err != nil {
		return nil, err
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DAG_UPDATED, "", snap)
	task := resp.GetTask()
	if resp.GetRefused() || task.GetStatus() != clefpb.DagTaskStatus_DAG_TASK_STATUS_RUNNING || strings.TrimSpace(task.GetPrompt()) == "" {
		return resp, nil
	}
	if sid := g.launchDAGTaskTurn(ctx, conn, pid, task); sid != "" {
		resp.Task.SessionId = sid
	}
	return resp, nil
}

func (g *Gateway) opOrchestrationGateCreate(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.DagGateCreateRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	gate, snap, err := g.orch.RegisterGate(in.GetProjectId(), in.GetGateId(), in.GetTitle(), in.GetPrompt())
	if err != nil {
		return nil, err
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DAG_UPDATED, "", snap)
	return gate, nil
}

func (g *Gateway) detectProjectWorktreeDrift(ctx context.Context, projectID string) (string, bool) {
	repoDir := g.ProjectDir(projectID)
	if repoDir == "" {
		return "", false
	}
	head := projects.ResolveGitHead(ctx, repoDir)
	mainSid := g.projectMainSessionID(projectID)
	mainSess := g.sessionSnapshot(mainSid)
	if mainSess == nil || mainSess.GetBaseCommit() == "" || head == "" {
		return head, false
	}
	return head, mainSess.GetBaseCommit() != head
}

func (g *Gateway) dispatchReadyDAGTasks(ctx context.Context, conn *peerConn, projectID string) {
	if g.orch == nil || g.baseCtx.Err() != nil {
		return
	}
	claimed, snap := g.orch.ClaimReadyTasks(projectID)
	if len(claimed) == 0 {
		return
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DAG_UPDATED, "", snap)
	for _, task := range claimed {
		g.launchDAGTaskTurn(ctx, conn, projectID, task)
	}
}

func (g *Gateway) launchDAGTaskTurn(
	ctx context.Context,
	conn *peerConn,
	projectID string,
	task *clefpb.DagTask,
) string {
	proj := g.projectSnapshot(projectID)
	useWorktree := proj != nil && proj.GetIsGitRepo()
	sess, err := g.createSessionInternal(ctx, &clefpb.CreateSessionRequest{
		ProjectId:   projectID,
		Title:       task.GetTitle(),
		ToolId:      task.GetToolId(),
		UseWorktree: useWorktree,
	})
	if err != nil {
		slog.Debug("create dag task session failed", "taskId", task.GetId(), "err", err)
		if _, snap, setErr := g.orch.SetTaskSessionAndStatus(projectID, task.GetId(), "", clefpb.DagTaskStatus_DAG_TASK_STATUS_FAILED); setErr == nil {
			g.savePersistedState()
			g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DAG_UPDATED, "", snap)
		}
		return ""
	}
	if _, snap, setErr := g.orch.SetTaskSessionAndStatus(projectID, task.GetId(), sess.GetId(), clefpb.DagTaskStatus_DAG_TASK_STATUS_RUNNING); setErr == nil {
		g.savePersistedState()
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DAG_UPDATED, sess.GetId(), snap)
	}
	runID := fmt.Sprintf("dagrun-%d", time.Now().UTC().UnixNano())
	prompt := task.GetPrompt()
	g.recordDispatchedUserPrompt(sess.GetId(), runID, task.GetToolId(), prompt)
	g.setSessionRunStatus(sess.GetId(), "running")
	sendReq := &clefpb.SendPromptRequest{
		SessionId: sess.GetId(),
		ProjectId: projectID,
		ToolId:    task.GetToolId(),
		Prompt:    prompt,
	}
	g.asyncWG.Go(func() {
		runErr := g.cfg.Loop.Submit(g.baseCtx, sess.GetId(), func(runCtx context.Context) error {
			return g.executeAgentTurn(runCtx, conn, sess.GetId(), runID, task.GetToolId(), prompt, sendReq)
		})
		g.finalizeDAGTaskRun(conn, projectID, task.GetId(), sess.GetId(), runErr)
	})
	return sess.GetId()
}

func (g *Gateway) finalizeDAGTaskRun(conn *peerConn, projectID, taskID, sessionID string, runErr error) {
	exitCode := int32(0)
	if runErr != nil {
		exitCode = 1
	}
	out := g.sessionLastOutputText(sessionID)
	sum := sha256.Sum256([]byte(out))
	_, snap, err := g.orch.CompleteTask(projectID, taskID, exitCode, hex.EncodeToString(sum[:]))
	if err != nil {
		slog.Debug("complete dag task failed", "taskId", taskID, "err", err)
		return
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DAG_UPDATED, sessionID, snap)
	if g.baseCtx.Err() == nil {
		g.dispatchReadyDAGTasks(g.baseCtx, conn, projectID)
	}
}

func (g *Gateway) sessionLastOutputText(sessionID string) string {
	g.runStateMu.RLock()
	defer g.runStateMu.RUnlock()
	return g.sessionLastOutput[sessionID]
}

func (g *Gateway) opOrchestrationGateResolve(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.DagGateResolveRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	resolvedBy := "local_host"
	if conn != nil && conn.peer.Principal.Name != "" {
		resolvedBy = conn.peer.Principal.Name
	}
	gate, snap, err := g.orch.ResolveGate(in.GetProjectId(), in.GetGateId(), in.GetApproved(), resolvedBy)
	if err != nil {
		return nil, err
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DAG_UPDATED, "", snap)
	if in.GetApproved() {
		g.dispatchReadyDAGTasks(ctx, conn, in.GetProjectId())
	}
	return gate, nil
}

func (g *Gateway) opTrustLedgerList(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	if g.trustLedger == nil {
		return &clefpb.TrustLedgerListResponse{}, nil
	}
	entries := g.trustLedger.List()
	out := make([]*clefpb.TrustLedgerEntry, 0, len(entries))
	for _, entry := range entries {
		out = append(out, trustLedgerEntryToPB(entry))
	}
	return &clefpb.TrustLedgerListResponse{Entries: out}, nil
}

func (g *Gateway) opTrustLedgerSet(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.trustLedger == nil {
		return nil, errors.New("trust ledger unavailable")
	}
	var in clefpb.TrustLedgerSetRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	entry, err := g.trustLedger.SetTrust(
		in.GetId(),
		trustEntryKindFromPB(in.GetKind()),
		in.GetSubjectPath(),
		in.GetContentSha256(),
		in.GetTrusted(),
		in.GetCapabilities(),
	)
	if err != nil {
		return nil, err
	}
	return trustLedgerEntryToPB(entry), nil
}

func (g *Gateway) opAuditReceiptsList(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.AuditReceiptsListRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	if g.guardian == nil {
		return &clefpb.AuditReceiptsListResponse{GuardianPolicy: &clefpb.GuardianPolicy{}}, nil
	}
	receipts := g.guardian.ListReceipts(int(in.GetLimit()), in.GetSessionId())
	out := make([]*clefpb.AuditReceipt, 0, len(receipts))
	for _, r := range receipts {
		out = append(out, auditReceiptToPB(r))
	}
	return &clefpb.AuditReceiptsListResponse{
		Receipts:       out,
		GuardianPolicy: guardianPolicyToPB(g.guardian.Policy()),
	}, nil
}

func (g *Gateway) opGuardianSetPolicy(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.guardian == nil {
		return nil, errors.New("guardian unavailable")
	}
	var in clefpb.GuardianPolicy
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	policy := auth.GuardianPolicy{
		Enabled:                     in.GetEnabled(),
		AllowLowRiskWorkspaceReads:  in.GetAllowLowRiskWorkspaceReads(),
		AllowLowRiskWorkspaceWrites: in.GetAllowLowRiskWorkspaceWrites(),
	}
	if err := g.guardian.SetPolicy(policy); err != nil {
		return nil, err
	}
	return guardianPolicyToPB(g.guardian.Policy()), nil
}

func (g *Gateway) opGuardianOverride(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if g.guardian == nil {
		return nil, errors.New("guardian unavailable")
	}
	var in clefpb.GuardianOverrideRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	receipt, err := g.guardian.RecordHumanOverride(in.GetReceiptId(), in.GetComment())
	if err != nil {
		return nil, err
	}
	pbReceipt := auditReceiptToPB(receipt)
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_AUDIT_RECORDED,
		receipt.SessionID,
		pbReceipt,
	)
	return pbReceipt, nil
}

func (g *Gateway) drainNextQueuedMessage(conn *peerConn, sessionID string) {
	if g.orch == nil || g.baseCtx.Err() != nil {
		return
	}
	next, ok := g.orch.PopNextQueued(sessionID)
	if !ok {
		return
	}
	remaining := g.orch.ListQueue(sessionID)
	g.savePersistedState()
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_QUEUE_UPDATED,
		sessionID,
		&clefpb.SessionQueueListResponse{SessionId: sessionID, Items: remaining},
	)
	sess := g.sessionSnapshot(sessionID)
	toolID := "claude"
	projectID := ""
	if sess != nil {
		toolID = fallbackStr(sess.GetToolId(), "claude")
		projectID = sess.GetProjectId()
	}
	runID := fmt.Sprintf("run-q-%d", time.Now().UTC().UnixNano())
	if g.cfg.Sessions != nil {
		if _, _, appendErr := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID: sessionID,
			CLI:       toolID,
			Type:      "chat.prompt",
			BlockID:   "blk-u-" + runID,
			BlockKind: sessionlog.BlockText,
			Payload:   map[string]string{"role": "user", "content": g.scrubber.ScrubString(next.GetPrompt())},
		}); appendErr != nil {
			slog.Debug("append queued prompt failed", "sessionId", sessionID, "err", appendErr)
		}
	}
	sendReq := &clefpb.SendPromptRequest{
		SessionId:   sessionID,
		ProjectId:   projectID,
		ToolId:      toolID,
		Prompt:      next.GetPrompt(),
		Model:       next.GetModel(),
		Effort:      next.GetEffort(),
		Attachments: next.GetAttachments(),
	}
	g.asyncWG.Go(func() {
		if err := g.cfg.Loop.Submit(g.baseCtx, sessionID, func(runCtx context.Context) error {
			return g.executeAgentTurn(runCtx, conn, sessionID, runID, toolID, next.GetPrompt(), sendReq)
		}); err != nil {
			slog.Debug("queued turn submit ended", "sessionId", sessionID, "err", err)
		}
	})
}

func (g *Gateway) copySessionEventsUpToSeq(orig *clefpb.Session, forkID string, upToSeq int64) {
	if g.cfg.Sessions == nil || orig == nil || upToSeq <= 0 {
		return
	}
	events, err := g.cfg.Sessions.Replay(orig.GetId(), 0)
	if err != nil {
		slog.Debug("fork replay skipped", "origId", orig.GetId(), "err", err)
		return
	}
	for _, ev := range events {
		if ev.Seq > upToSeq {
			break
		}
		if _, _, appendErr := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID: forkID,
			ProjectID: orig.GetProjectId(),
			CLI:       orig.GetToolId(),
			Type:      ev.Type,
			BlockID:   ev.BlockID,
			BlockKind: ev.BlockKind,
			Payload:   ev.Payload,
		}); appendErr != nil {
			slog.Debug("fork event append failed", "forkId", forkID, "err", appendErr)
			return
		}
	}
}

func trustEntryKindFromPB(k clefpb.TrustEntryKind) auth.TrustEntryKind {
	switch k {
	case clefpb.TrustEntryKind_TRUST_ENTRY_KIND_WORKSPACE_SETUP:
		return auth.TrustKindWorkspaceSetup
	case clefpb.TrustEntryKind_TRUST_ENTRY_KIND_LIFECYCLE_HOOK:
		return auth.TrustKindLifecycleHook
	case clefpb.TrustEntryKind_TRUST_ENTRY_KIND_PLUGIN_MANIFEST:
		return auth.TrustKindPluginManifest
	default:
		return ""
	}
}

func trustEntryKindToPB(k auth.TrustEntryKind) clefpb.TrustEntryKind {
	switch k {
	case auth.TrustKindWorkspaceSetup:
		return clefpb.TrustEntryKind_TRUST_ENTRY_KIND_WORKSPACE_SETUP
	case auth.TrustKindLifecycleHook:
		return clefpb.TrustEntryKind_TRUST_ENTRY_KIND_LIFECYCLE_HOOK
	case auth.TrustKindPluginManifest:
		return clefpb.TrustEntryKind_TRUST_ENTRY_KIND_PLUGIN_MANIFEST
	default:
		return clefpb.TrustEntryKind_TRUST_ENTRY_KIND_UNSPECIFIED
	}
}

func trustEntryStatusToPB(s auth.TrustEntryStatus) clefpb.TrustEntryStatus {
	switch s {
	case auth.TrustStatusUntrusted:
		return clefpb.TrustEntryStatus_TRUST_ENTRY_STATUS_UNTRUSTED
	case auth.TrustStatusTrusted:
		return clefpb.TrustEntryStatus_TRUST_ENTRY_STATUS_TRUSTED
	case auth.TrustStatusModified:
		return clefpb.TrustEntryStatus_TRUST_ENTRY_STATUS_MODIFIED
	case auth.TrustStatusRevoked:
		return clefpb.TrustEntryStatus_TRUST_ENTRY_STATUS_REVOKED
	default:
		return clefpb.TrustEntryStatus_TRUST_ENTRY_STATUS_UNSPECIFIED
	}
}

func trustLedgerEntryToPB(e auth.TrustLedgerEntry) *clefpb.TrustLedgerEntry {
	return &clefpb.TrustLedgerEntry{
		Id:            e.ID,
		Kind:          trustEntryKindToPB(e.Kind),
		SubjectPath:   e.SubjectPath,
		ContentSha256: e.ContentSHA256,
		TrustedSha256: e.TrustedSHA256,
		Status:        trustEntryStatusToPB(e.Status),
		Capabilities:  append([]string(nil), e.Capabilities...),
		UpdatedAt:     e.UpdatedAt,
	}
}

func guardianPolicyToPB(p auth.GuardianPolicy) *clefpb.GuardianPolicy {
	return &clefpb.GuardianPolicy{
		Enabled:                     p.Enabled,
		AllowLowRiskWorkspaceReads:  p.AllowLowRiskWorkspaceReads,
		AllowLowRiskWorkspaceWrites: p.AllowLowRiskWorkspaceWrites,
	}
}

func auditReceiptToPB(r auth.AuditReceipt) *clefpb.AuditReceipt {
	risk := clefpb.RiskLevel_RISK_LEVEL_HIGH
	if r.RiskLevel == "critical" {
		risk = clefpb.RiskLevel_RISK_LEVEL_CRITICAL
	}
	decision := clefpb.GuardianDecisionKind_GUARDIAN_DECISION_KIND_ESCALATE_HUMAN
	switch r.Decision {
	case auth.GuardianAllowLowRisk:
		decision = clefpb.GuardianDecisionKind_GUARDIAN_DECISION_KIND_LOW_RISK_ALLOW
	case auth.GuardianDeny:
		decision = clefpb.GuardianDecisionKind_GUARDIAN_DECISION_KIND_DENY
	}
	return &clefpb.AuditReceipt{
		ReceiptId:      r.ReceiptID,
		SessionId:      r.SessionID,
		ProjectId:      r.ProjectID,
		ActionKind:     r.ActionKind,
		TargetResource: r.TargetResource,
		RiskLevel:      risk,
		Decision:       decision,
		Reviewer:       r.Reviewer,
		Rationale:      r.Rationale,
		ServerStampHex: r.ServerStampHex,
		CreatedAt:      r.CreatedAt,
	}
}
