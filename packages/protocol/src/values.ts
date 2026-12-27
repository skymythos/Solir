export const commitWidth = { short: 7, standard: 8, detail: 9 } as const;
export const turnStatus = {
  accepted: "accepted",
  running: "running",
  waitingApproval: "waiting_approval",
  stopping: "stopping",
  stopped: "stopped",
  finishing: "finishing",
  interrupted: "interrupted",
  unknown: "unknown",
  failed: "failed",
  done: "done",
} as const;
export const turnPhase = {
  commentary: "commentary",
  goalContinuation: "goal_continuation",
  proposedPlan: "proposed_plan",
  finalAnswer: "final_answer",
} as const;
export const goalStatus = { active: "active", complete: "complete" } as const;
export const approvalStatus = {
  pending: "pending",
  approved: "approved",
  rejected: "rejected",
} as const;
export const openPullRequestState = "OPEN";
export const cancelNavigation = "cancel";
