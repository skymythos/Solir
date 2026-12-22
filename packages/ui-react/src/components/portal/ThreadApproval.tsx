import { PortalApprovalCard } from "./PortalApprovalCard";
import { ArrowLeft, Check, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { useSlice, useDispatch } from "../../primitives/StaveContext";
import { useNativeComponentRegistered } from "../../primitives/NativeComponentRegistry";
import type { BlockStructuralDescriptor } from "@solir/protocol";
import type { AuthoritativeApprovalRecord as Request } from "@solir/stave";

function Receipt({ item, main }: { readonly item: Request; readonly main?: string }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const allowed = item.status === "approved";
  let label = t("decision.rejected");
  if (allowed) label = t("decision.approved");
  if (allowed && item.grantScope === "project") label = t("decision.remembered");
  return (
    <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
      {allowed && <Check className="size-3.5 shrink-0 text-emerald-500" />}
      {!allowed && <X className="size-3.5 shrink-0" />}
      <span className="shrink-0">{label}</span>
      <span className="truncate font-mono" title={item.action}>
        {item.action}
      </span>
      {main && (
        <button
          type="button"
          onClick={() => void dispatch({ kind: "session.select", sessionId: main })}
          className="ml-auto flex shrink-0 cursor-pointer items-center gap-1 hover:text-foreground"
        >
          <ArrowLeft className="size-3" />
          {t("decision.back")}
        </button>
      )}
    </div>
  );
}

export function requestOwner(item: Request, session: string, main?: string, project?: string) {
  if (item.projectId && item.projectId !== project) return false;
  if (item.sessionId) return item.sessionId === session;
  return !main || session === main;
}
export function replacesTool(request?: Request, block?: BlockStructuralDescriptor) {
  if (!request?.sessionId || request.status !== "pending" || block?.kind !== "tool_call")
    return false;
  if (block.turnId && block.turnId !== request.taskId) return false;
  return block.streaming && Boolean(block.command) && block.command === request.action;
}

export function useThreadApproval() {
  const sid = useSlice((s) => s.activeSessionId);
  const project = useSlice((s) => s.projects.find((p) => p.id === s.activeProjectId));
  const runId = useSlice((s) => s.sessions.find((entry) => entry.id === sid)?.latestRun?.runId);
  const records = useSlice((s) => s.approvalsById);
  const modal = useSlice((s) => s.activeApprovalModalId);
  const native = useNativeComponentRegistered("solir.security-modal");
  if (native || modal) return { row: null };
  const main = project?.mainSessionId;
  const mine = Object.values(records).filter((a) => requestOwner(a, sid, main, project?.id));
  const pending = mine.filter((a) => a.status === "pending");
  const request = pending.find((a) => a.sessionId) ?? pending[0];
  if (request)
    return {
      request,
      row: <PortalApprovalCard key={request.id} approval={request} total={pending.length} />,
    };
  if (!sid || sid === main || !runId) return { row: null };
  const receipt = mine.findLast(
    (a) => a.sessionId === sid && a.taskId === runId && a.status !== "pending"
  );
  if (!receipt) return { row: null };
  return { row: <Receipt item={receipt} main={main} /> };
}
