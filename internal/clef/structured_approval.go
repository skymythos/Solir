package clef

import (
	"fmt"
	"log/slog"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func (b *structuredStreamBridge) spawnApprovalHandler(prompt adapters.ApprovalPrompt) {
	b.approvalWG.Go(func() {
		decision := b.resolveCodexApproval(prompt)
		if err := b.gw.adapters.RespondApproval(b.sessionID, prompt.RequestID, decision); err != nil {
			slog.Debug("codex respond approval skipped", "sessionId", b.sessionID, "requestId", prompt.RequestID, "err", err)
		}
	})
}

func (b *structuredStreamBridge) spawnUserInputHandler(prompt adapters.UserInputPrompt) {
	b.approvalWG.Go(func() {
		answers := b.resolveCodexUserInput(prompt)
		if err := b.gw.adapters.RespondUserInput(b.sessionID, prompt.RequestID, answers); err != nil {
			slog.Debug("codex respond user input skipped", "sessionId", b.sessionID, "requestId", prompt.RequestID, "err", err)
		}
	})
}

func (b *structuredStreamBridge) resolveCodexUserInput(prompt adapters.UserInputPrompt) map[string][]string {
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

func mapApprovalPromptToGuardianAction(prompt adapters.ApprovalPrompt) string {
	kind := strings.ToLower(strings.TrimSpace(prompt.Kind))
	switch kind {
	case "read", "search", "workspace_read":
		return "workspace_read"
	case "file_change", "edit", "write", "workspace_write":
		return "workspace_write"
	case "":
		return "command_execution"
	default:
		return kind
	}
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

func isApprovalTargetProtected(actionKind, target, userHome string) bool {
	if actionKind != "workspace_read" && actionKind != "workspace_write" {
		return false
	}
	trimmed := strings.TrimSpace(target)
	if trimmed == "" || trimmed == "." {
		return false
	}
	return sandbox.ValidateGrantPath(trimmed, userHome) != nil
}

func (b *structuredStreamBridge) delegatedDispatch(prompt adapters.ApprovalPrompt) bool {
	if !prompt.CoordinatorDispatch || b.toolID != "agy" || b.conn == nil || !isLocalIPCTransport(b.conn.peer.Transport) {
		return false
	}
	if b.runID == "" || b.gw.dispatchRun(b.sessionID) != b.runID || b.gw.currentPermissionMode() == clefpb.PermissionMode_PERMISSION_MODE_STRICT {
		return false
	}
	return b.gw.authorizeCoordinatorSessionScope(b.projectID, b.sessionID, "project_dispatch_thread") == nil
}

func (b *structuredStreamBridge) evaluateCodexGuardian(prompt adapters.ApprovalPrompt, destructive bool) (string, bool) {
	if b.gw.guardian == nil {
		return "", false
	}
	actionKind := mapApprovalPromptToGuardianAction(prompt)
	receipt, ok := b.gw.recordGuardianEvaluation(auth.GuardianActionInput{
		AgentMode: b.agentMode, WorkspaceBound: b.withinAgentScope(actionKind, prompt),
		DelegatedDispatch: b.delegatedDispatch(prompt),
		SessionID:         b.sessionID,
		ProjectID:         b.projectID,
		ActionKind:        actionKind,
		TargetResource:    prompt.Target,
		Command:           prompt.Target,
		Transport:         peerTransportName(b.conn),
		ProtectedPath:     isApprovalTargetProtected(actionKind, prompt.Target, b.gw.cfg.UserHome),
		Destructive:       destructive,
	})
	if !ok {
		return "", false
	}
	if receipt.Decision == auth.GuardianAllowLowRisk && prompt.Kind != "exit_plan" {
		return "accept", true
	}
	if receipt.Decision == auth.GuardianDeny {
		return "decline", true
	}
	return "", false
}

func (b *structuredStreamBridge) resolveCodexApproval(prompt adapters.ApprovalPrompt) string {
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

	destructive := isCodexPromptDestructive(prompt)
	if decision, handled := b.evaluateCodexGuardian(prompt, destructive); handled {
		return decision
	}

	reply, _, err := b.gw.requestApproval(withPermissionHookDispatched(b.ctx), b.conn, &clefpb.ApprovalRequest{
		ApprovalId:     fmt.Sprintf("ap-%s-%s-%s", fallbackStr(b.toolID, "agent"), b.runID, sanitizeCodexBlockSuffix(prompt.RequestID, 0)),
		RunId:          b.runID,
		SessionId:      b.sessionID,
		ProjectId:      b.projectID,
		Kind:           clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:      codexApprovalRiskLevel(prompt, destructive),
		TargetResource: prompt.Target,
		ImpactScope:    fallbackStr(prompt.ImpactScope, "Agent action requires approval"),
	}, b.toolID, prompt.Kind)
	if err != nil {
		return "decline"
	}
	return mapGrantScopeToCodexDecision(reply.GetGrantScope())
}

func isCodexPromptDestructive(prompt adapters.ApprovalPrompt) bool {
	if prompt.Kind == "permissions" {
		return true
	}
	lower := strings.ToLower(prompt.Target + " " + prompt.ImpactScope)
	for _, kw := range []string{"rm -rf", "git push --force", "drop table", "delete", "deploy", "publish"} {
		if strings.Contains(lower, kw) {
			return true
		}
	}
	return false
}

func codexApprovalRiskLevel(prompt adapters.ApprovalPrompt, destructive bool) clefpb.RiskLevel {
	if destructive || prompt.Kind == "permissions" {
		return clefpb.RiskLevel_RISK_LEVEL_CRITICAL
	}
	return clefpb.RiskLevel_RISK_LEVEL_HIGH
}

func mapGrantScopeToCodexDecision(scope clefpb.GrantScope) string {
	switch scope {
	case clefpb.GrantScope_GRANT_SCOPE_ONCE, clefpb.GrantScope_GRANT_SCOPE_PROJECT:
		return "accept"
	default:
		return "decline"
	}
}
