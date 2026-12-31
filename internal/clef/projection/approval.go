package projection

import (
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func ApprovalStatusForGrant(scope clefpb.GrantScope) clefpb.ApprovalStatus {
	if scope != clefpb.GrantScope_GRANT_SCOPE_DENY && scope != clefpb.GrantScope_GRANT_SCOPE_UNSPECIFIED {
		return clefpb.ApprovalStatus_APPROVAL_STATUS_APPROVED
	}
	return clefpb.ApprovalStatus_APPROVAL_STATUS_REJECTED
}

func BuildApprovalRecord(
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

func DomainAccessApprovalRequest(approvalID, projectID, host string) *clefpb.ApprovalRequest {
	return &clefpb.ApprovalRequest{
		ApprovalId:     approvalID,
		ProjectId:      projectID,
		Kind:           clefpb.ApprovalKind_APPROVAL_KIND_DOMAIN_ACCESS,
		RiskLevel:      clefpb.RiskLevel_RISK_LEVEL_CRITICAL,
		TargetResource: host,
		ImpactScope:    "Network access",
	}
}
