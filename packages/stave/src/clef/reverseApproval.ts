import type { ApprovalDecision, NativeModules } from "@solir/native-spec";
import { RiskLevel, type MessageShape, type ApprovalRequestSchema } from "@solir/protocol";
import { mapRiskLevel } from "./mappers";
export async function authorizeReverseApproval(
  native: NativeModules,
  ap: MessageShape<typeof ApprovalRequestSchema>
): Promise<ApprovalDecision> {
  if (Number(ap.expiresAtUnix) <= Date.now() / 1000) throw new Error("Approval expired");
  if (ap.riskLevel !== RiskLevel.HIGH && ap.riskLevel !== RiskLevel.CRITICAL)
    throw new Error("Unsupported approval risk level");
  const decision = await native.trust.authorize({
    approvalId: ap.approvalId,
    challengeHash: ap.challengeHash,
    nonce: ap.nonce,
    riskLevel: mapRiskLevel(ap.riskLevel),
    textKeyIndex: ap.textKeyIndex,
    textArgs: ap.textArgs,
    targetResource: ap.targetResource,
    impactScope: ap.impactScope,
    allowRememberForProject: ap.allowRememberForProject,
    expiresAtUnix: Number(ap.expiresAtUnix),
  });
  if (
    (decision.grantScope === "project" && !ap.allowRememberForProject) ||
    !decision.signatureHex ||
    !decision.publicKeyHex
  )
    throw new Error("Invalid approval scope or signature");
  if (Number(ap.expiresAtUnix) <= Date.now() / 1000) throw new Error("Approval expired");
  return decision;
}

export function startApproval(
  approvals: Map<string, { reqId: string; expires: number }>,
  reqId: string,
  ap: MessageShape<typeof ApprovalRequestSchema>
) {
  const now = Date.now() / 1000;
  for (const [id, entry] of approvals) {
    if (entry.expires <= now) approvals.delete(id);
  }
  const prior = approvals.get(ap.approvalId);
  if (prior?.reqId === reqId) return false;
  if (prior || !ap.approvalId || !ap.nonce || !ap.challengeHash)
    throw new Error("Invalid or duplicate approval");
  approvals.set(ap.approvalId, { reqId, expires: Number(ap.expiresAtUnix) });
  return true;
}
