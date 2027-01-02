package clef

import (
	"fmt"
	"log/slog"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

func (b *structuredStreamBridge) spawnApprovalHandler(prompt adapters.ApprovalPrompt) {
	b.approvalWG.Go(func() {
		decision := b.resolveRuntimeApproval(prompt)
		if err := b.gw.adapters.RespondApproval(b.sessionID, prompt.RequestID, decision); err != nil {
			slog.Debug("runtime respond approval skipped", "sessionId", b.sessionID, "requestId", prompt.RequestID, "err", err)
		}
	})
}

func (b *structuredStreamBridge) spawnUserInputHandler(prompt adapters.UserInputPrompt) {
	b.approvalWG.Go(func() {
		answers := b.resolveRuntimeUserInput(prompt)
		if err := b.gw.adapters.RespondUserInput(b.sessionID, prompt.RequestID, answers); err != nil {
			slog.Debug("runtime respond user input skipped", "sessionId", b.sessionID, "requestId", prompt.RequestID, "err", err)
		}
	})
}

func (b *structuredStreamBridge) resolveRuntimeUserInput(prompt adapters.UserInputPrompt) map[string][]string {
	pbQuestions := make([]*clefpb.UserInputQuestion, 0, len(prompt.Questions))
	for _, q := range prompt.Questions {
		opts := make([]*clefpb.UserInputOption, 0, len(q.Options))
		for _, o := range q.Options {
			opts = append(opts, &clefpb.UserInputOption{
				Label:       o.Label,
				Description: o.Description,
			})
		}
		pbQuestions = append(pbQuestions, &clefpb.UserInputQuestion{
			Id:          q.ID,
			Header:      q.Header,
			Question:    q.Question,
			AllowOther:  q.AllowOther,
			MaskInput:   q.MaskInput,
			MultiSelect: q.MultiSelect,
			Options:     opts,
		})
	}
	reply, err := b.gw.RequestUserInput(b.ctx, b.conn, &clefpb.UserInputRequest{
		RequestId: prompt.RequestID,
		SessionId: b.sessionID,
		RunId:     b.runID,
		Questions: pbQuestions,
	})
	if err != nil || reply.GetDismissed() {
		return map[string][]string{}
	}
	answers := make(map[string][]string, len(reply.GetAnswers()))
	for qID, ans := range reply.GetAnswers() {
		if ans == nil {
			continue
		}
		answers[qID] = append([]string(nil), ans.GetAnswers()...)
	}
	return answers
}

func peerTransportName(conn *peerConn) string {
	if conn == nil {
		return "unpaired"
	}
	if isLocalIPCTransport(conn.peer.Transport) {
		return "unix-socket"
	}
	if conn.peer.Transport == "iroh-p2p" && strings.TrimSpace(conn.peer.DevicePubKeyHex) != "" {
		return "paired-p2p"
	}
	return "unpaired"
}

func (b *structuredStreamBridge) delegatedDispatch(prompt adapters.ApprovalPrompt) bool {
	if prompt.CoordinatorProject == "" || prompt.CoordinatorProject != b.projectID || b.conn == nil || !isLocalIPCTransport(b.conn.peer.Transport) {
		return false
	}
	if b.runID == "" || b.gw.dispatchRun(b.sessionID) != b.runID || b.gw.strictRun(b.sessionID) {
		return false
	}
	if mode, _ := b.gw.turnModes.Load(b.sessionID); mode == "workspace" && !b.activeWorkspaceCoordinator() {
		return false
	}
	return b.gw.authorizeCoordinatorSessionScope(b.projectID, b.sessionID, dispatchThreadTool) == nil
}

func (b *structuredStreamBridge) activeWorkspaceCoordinator() bool {
	if b.readOnly || !b.runPermissionValid() {
		return false
	}
	a, _ := b.ctx.Value(agentRunKey{}).(agentRun)
	raw, _ := b.gw.dispatchGrants.Load(b.runID)
	binding, ok := raw.(dispatchBinding)
	return ok && binding.owner == b.sessionID && binding.authority == a &&
		a.root == b.sessionID && a.run == b.runID && a.project == b.projectID && a.parentRun == ""
}

func (b *structuredStreamBridge) assessApproval(prompt adapters.ApprovalPrompt) adapters.ApprovalAssessment {
	a, _ := b.ctx.Value(agentRunKey{}).(agentRun)
	mode, _ := b.gw.turnModes.Load(b.sessionID)
	workspace, _ := mode.(string)
	return (adapters.PermissionScope{
		ToolID: b.toolID, Mode: a.mode, WorkspaceMode: workspace, WorkDir: b.workDir, UserHome: b.gw.cfg.UserHome,
		ReadOnlySourceDir: b.readOnlySourceDir, AllowSourceRel: projects.SourcePathAllowed,
		ReadOnly: b.readOnly, Local: b.conn != nil && isLocalIPCTransport(b.conn.peer.Transport),
		DispatchGranted: b.delegatedDispatch(prompt),
	}).Assess(prompt)
}

func (b *structuredStreamBridge) evaluateRuntimeAction(prompt adapters.ApprovalPrompt, action adapters.ApprovalAssessment) (string, bool) {
	if b.gw.guardian == nil {
		return "", false
	}
	receipt, ok := b.gw.recordGuardianEvaluation(auth.GuardianActionInput{
		Runtime:   action,
		SessionID: b.sessionID, ProjectID: b.projectID,
		ActionKind: action.Kind(), TargetResource: prompt.Target, Command: prompt.Target,
		Transport: peerTransportName(b.conn), ProtectedPath: action.ProtectedPath(), Destructive: action.Destructive(),
	})
	if !ok {
		return "", false
	}
	if receipt.Decision == auth.GuardianAllowLowRisk {
		return "accept", true
	}
	if receipt.Decision == auth.GuardianDeny {
		return "decline", true
	}
	return "", false
}

func (b *structuredStreamBridge) runPermissionValid() bool {
	if b.ctx == nil || b.ctx.Err() != nil {
		return false
	}
	a, ok := b.ctx.Value(agentRunKey{}).(agentRun)
	if !ok || a.peer != b.conn || a.run == "" || !b.gw.runPermissionCurrent(a, b.sessionID) {
		return false
	}
	b.gw.runStateMu.RLock()
	active := b.gw.sessionActivity[b.sessionID]
	b.gw.runStateMu.RUnlock()
	return active.mayFinish(b.runID) && active.status != runStopping && active.tool == b.toolID
}

func (b *structuredStreamBridge) approvalValid(prompt adapters.ApprovalPrompt) bool {
	if !b.runPermissionValid() {
		return false
	}
	a, _ := b.ctx.Value(agentRunKey{}).(agentRun)
	if a.repair != nil {
		return b.validRepairFile(a.repair, prompt)
	}
	mode, _ := b.gw.turnModes.Load(b.sessionID)
	if prompt.CoordinatorProject != "" && (!b.readOnly || mode == "workspace") {
		return b.delegatedDispatch(prompt)
	}
	return true
}

func (b *structuredStreamBridge) validRepairFile(p *repairLaunch, prompt adapters.ApprovalPrompt) bool {
	if prompt.VerifiedPath == "" || prompt.VerifiedCommand || prompt.CoordinatorProject != "" {
		return false
	}
	if b.sessionID != p.grant.bound.SessionId || b.workDir != p.grant.dir || b.gw.currentRepair(p, false) != nil {
		return false
	}
	return b.assessApproval(prompt).Allows(prompt.ActionKind(), prompt.Target)
}

func (b *structuredStreamBridge) resolveRuntimeApproval(prompt adapters.ApprovalPrompt) string {
	if !b.approvalValid(prompt) {
		return "decline"
	}
	matchTarget := fallbackStr(prompt.Target, prompt.Kind)
	if blocked, _ := b.gw.dispatchHook(
		b.ctx,
		b.projectID,
		b.sessionID,
		clefpb.HookEventKind_HOOK_EVENT_KIND_PERMISSION_REQUEST,
		matchTarget,
		map[string]any{
			"requestId":   prompt.RequestID,
			"kind":        prompt.Kind,
			"target":      prompt.Target,
			"impactScope": prompt.ImpactScope,
			"toolId":      b.toolID,
		},
	); blocked {
		return "decline"
	}

	action := b.assessApproval(prompt)
	if decision, handled := b.evaluateRuntimeAction(prompt, action); handled {
		if decision == "accept" && !b.approvalValid(prompt) {
			return "decline"
		}
		return decision
	}

	reply, _, err := b.gw.requestApproval(withPermissionHookDispatched(b.ctx), b.conn, &clefpb.ApprovalRequest{
		ApprovalId:     fmt.Sprintf("ap-%s-%s-%s", fallbackStr(b.toolID, "agent"), b.runID, projection.BlockSuffix(prompt.RequestID, 0)),
		RunId:          b.runID,
		SessionId:      b.sessionID,
		ProjectId:      b.projectID,
		Kind:           clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:      approvalRiskLevel(action.Destructive()),
		TargetResource: prompt.Target,
		ImpactScope:    fallbackStr(prompt.ImpactScope, "Agent action requires approval"),
	}, b.toolID, prompt.Kind)
	if err != nil || !b.approvalValid(prompt) {
		return "decline"
	}
	return runtimeDecision(reply.GetGrantScope())
}

func approvalRiskLevel(critical bool) clefpb.RiskLevel {
	if critical {
		return clefpb.RiskLevel_RISK_LEVEL_CRITICAL
	}
	return clefpb.RiskLevel_RISK_LEVEL_HIGH
}

func runtimeDecision(scope clefpb.GrantScope) string {
	switch scope {
	case clefpb.GrantScope_GRANT_SCOPE_ONCE, clefpb.GrantScope_GRANT_SCOPE_PROJECT:
		return "accept"
	default:
		return "decline"
	}
}
