import type { ParsedIntentRegistry } from "../intents/parseTypes";
import type { ControllerContext } from "./types";

type ApprovalHandlers = Pick<ParsedIntentRegistry, "approval.openModal" | "approval.resolve">;

export function createApprovalHandlers(
  ctx: ControllerContext,
  revealOwner: (
    ctx: ControllerContext,
    approvalId: string | null,
    sessionId: string,
    projectId?: string
  ) => void | Promise<void>
): ApprovalHandlers {
  return {
    "approval.openModal": ({ approvalId }) => {
      const request = ctx.store.getState().approvalsById[approvalId ?? ""];
      if (request?.status === "pending" && request.sessionId)
        return revealOwner(ctx, approvalId, request.sessionId, request.projectId);
      ctx.store.setState({ activeApprovalModalId: approvalId });
    },
    "approval.resolve": () => ctx.showToast(ctx.i18n.t("web:thread.approvalCard")),
  };
}
