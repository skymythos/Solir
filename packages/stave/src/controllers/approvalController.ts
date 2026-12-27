import type { ParsedIntentRegistry } from "../intents/parseTypes";
import type { ControllerContext } from "./types";

type ApprovalHandlers = Pick<ParsedIntentRegistry, "approval.openModal" | "approval.resolve">;

export function createApprovalHandlers(ctx: ControllerContext): ApprovalHandlers {
  return {
    "approval.openModal": ({ approvalId }) =>
      ctx.store.setState({ activeApprovalModalId: approvalId }),
    "approval.resolve": () => ctx.showToast(ctx.i18n.t("web:thread.approvalCard")),
  };
}
