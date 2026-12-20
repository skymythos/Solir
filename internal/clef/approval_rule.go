package clef

import (
	"fmt"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

func (g *Gateway) approvalRule(conn *peerConn, req *clefpb.ApprovalRequest, runtime, operation string, scope []string) auth.TrustLedgerEntry {
	if conn == nil || g.trustLedger == nil || !isLocalIPCTransport(conn.peer.Transport) || g.currentPermissionMode() == clefpb.PermissionMode_PERMISSION_MODE_STRICT {
		return auth.TrustLedgerEntry{}
	}
	target := req.GetTargetResource()
	if runtime == "" || operation == "" || strings.TrimSpace(target) == "" || !g.canRememberAction(req, operation) {
		return auth.TrustLedgerEntry{}
	}
	binding := []string{conn.peer.DevicePubKeyHex, req.GetProjectId(), req.GetSessionId(), runtime, operation, req.GetKind().String(), req.GetRiskLevel().String(), target, req.GetImpactScope()}
	if operation != "domain" {
		session := g.sessionSnapshot(req.GetSessionId())
		if len(scope) == 0 {
			mode, _ := g.turnModes.Load(req.GetSessionId())
			scope = []string{fmt.Sprint(mode), session.GetAgentProfileId()}
		}
		binding = append(binding, session.GetWorktreePath(), session.GetSandboxProfileId())
		binding = append(binding, scope...)
	}
	digest := auth.ComputeContentSHA256(fmt.Appendf(nil, "%q", binding))
	label := g.scrubber.ScrubString(target)
	if operation == "prompt" {
		label = truncateOutputTail(label, 160)
	}
	return g.trustLedger.Evaluate("approval-"+digest, auth.TrustKindApproval, label, digest, []string{runtime, operation, req.GetSessionId()})
}

func (g *Gateway) canRememberAction(req *clefpb.ApprovalRequest, operation string) bool {
	if req.GetKind() == clefpb.ApprovalKind_APPROVAL_KIND_DOMAIN_ACCESS {
		return operation == "domain"
	}
	if req.GetKind() != clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION || req.GetRiskLevel() != clefpb.RiskLevel_RISK_LEVEL_HIGH || req.GetSessionId() == "" || req.GetProjectId() == "" {
		return false
	}
	kind := mapApprovalPromptToGuardianAction(adapters.ApprovalPrompt{Kind: operation})
	target := req.GetTargetResource()
	input := auth.GuardianActionInput{ActionKind: kind, Command: target + " " + req.GetImpactScope(), ProtectedPath: isApprovalTargetProtected(kind, target, g.cfg.UserHome)}
	if blocked, _ := auth.IsKernelRedline(input); blocked {
		return false
	}
	switch operation {
	case "prompt", "command_execution", "file_change", "read", "edit", "workspace_read", "workspace_write":
		return true
	default:
		return false
	}
}
