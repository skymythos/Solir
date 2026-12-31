import {
  cancelNavigation,
  ClefOp,
  CodeNavigationRequestSchema,
  isMessage,
  ListFilesRequestSchema,
} from "@solir/protocol";
import { scheduleOnce, type ScheduledHandle } from "../scheduler/clock";

const operationBudgetMs: Partial<Record<ClefOp, number>> = {
  [ClefOp.COORDINATION_SETTINGS]: 10_000,
  [ClefOp.COORDINATION_RESOLVE]: 10_000,
  [ClefOp.SESSION_PREDICTION]: 15_000,
  [ClefOp.NAVIGATION_SETTINGS]: 10_000,
  [ClefOp.SESSION_FORK]: 60_000,
  [ClefOp.SESSION_PROCESSES]: 10_000,
  [ClefOp.SESSION_STOP]: 10_000,
  [ClefOp.GITHUB_PR_REVIEW]: 30_000,
  [ClefOp.SESSION_RECEIPT]: 10_000,
  [ClefOp.SESSION_REVISE]: 30_000,
  [ClefOp.SESSION_SEND]: 30_000,
  [ClefOp.FILE_VIEWER]: 10_000,
  [ClefOp.SESSION_PREPARE_HANDOFF]: 15_000,
  [ClefOp.SANDBOX_CHECK_AUTH]: 17_000,
};

const navigationBudgetMs = { cancel: 3000, swift: 40_000, query: 20_000 };
const contentSearchBudgetMs = 7000;

function callBudget(op: ClefOp, request: unknown) {
  if (op === ClefOp.CODE_NAVIGATION && isMessage(request, CodeNavigationRequestSchema)) {
    if (request.action === cancelNavigation) return navigationBudgetMs.cancel;
    if (request.path.toLowerCase().endsWith(".swift")) return navigationBudgetMs.swift;
    return navigationBudgetMs.query;
  }
  if (
    op === ClefOp.PROJECT_LIST_FILES &&
    isMessage(request, ListFilesRequestSchema) &&
    request.contentQuery
  )
    return contentSearchBudgetMs;
  return operationBudgetMs[op];
}

export function watchCall(
  op: ClefOp,
  request: unknown,
  reject: (error: Error) => void
): ScheduledHandle | undefined {
  const budget = callBudget(op, request);
  if (!budget) return;
  return scheduleOnce(budget, () =>
    reject(new Error("No confirmation received. Recheck the status."))
  );
}
