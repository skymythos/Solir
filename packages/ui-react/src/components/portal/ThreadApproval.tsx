import {
  activeApprovalSession,
  approvalRun,
  currentRequest,
  PortalApprovalCard,
} from "./PortalApprovalCard";
import { ArrowLeft, Check, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { useSlice, useDispatch } from "../../primitives/StaveContext";
import { useNativeComponentRegistered } from "../../primitives/NativeComponentRegistry";
import type { BlockStructuralDescriptor, SessionSummary } from "@solir/protocol";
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

export function useDirectRequest() {
  const native = useNativeComponentRegistered("solir.security-modal");
  return useSlice((s) => {
    if (native || s.activeApprovalModalId) return;
    return Object.values(s.approvalsById).find((item) => currentRequest(s, item));
  });
}

export function approvalBranch(sessions: readonly SessionSummary[], owner?: SessionSummary) {
  if (!owner?.workspaceId || owner.branch) return owner?.branch;
  const root = sessions.find((s) => s.id === owner.workspaceId && s.projectId === owner.projectId);
  return root?.branch;
}

export function useThreadApproval(inspector = false) {
  const sid = useSlice((s) => s.activeSessionId);
  const project = useSlice((s) => s.projects.find((p) => p.id === s.activeProjectId));
  const sessions = useSlice((s) => s.sessions);
  const active = useSlice(activeApprovalSession);
  const runId = useSlice((s) => active && approvalRun(active, s));
  const records = useSlice((s) => s.approvalsById);
  const modal = useSlice((s) => s.activeApprovalModalId);
  const native = useNativeComponentRegistered("solir.security-modal");
  const next = useDirectRequest();
  const count = useSlice(
    (s) => Object.values(s.approvalsById).filter((item) => currentRequest(s, item)).length
  );
  if (native || modal) return { row: null };
  const main = project?.mainSessionId;
  const mine = Object.values(records).filter((a) => requestOwner(a, sid, main, project?.id));
  const unbound = mine.filter((a) => !inspector && !a.sessionId && a.status === "pending");
  const request = next ?? unbound[0];
  if (!request) {
    const receipt = mine.findLast(
      (a) => runId && a.sessionId === sid && a.taskId === runId && a.status !== "pending"
    );
    return receiptRow(receipt, active, main, inspector);
  }
  const owner = sessions.find((session) => session.id === request.sessionId);
  return {
    request,
    row: (
      <PortalApprovalCard
        key={request.id}
        approval={request}
        agent={owner?.cli}
        branch={approvalBranch(sessions, owner)}
        total={count + unbound.length}
      />
    ),
  };
}

export function ApprovalDock({ inspector = false }: { readonly inspector?: boolean }) {
  const { row } = useThreadApproval(inspector);
  if (!row) return null;
  return (
    <div className="solir-thread-column relative z-20 shrink-0 pb-2" data-testid="approval-dock">
      {row}
    </div>
  );
}

function receiptRow(
  receipt: Request | undefined,
  active: SessionSummary | undefined,
  projectMain: string | undefined,
  inspector: boolean
) {
  if (!receipt || !active || active.archived) return { row: null };
  const main = active.parentSessionId || projectMain;
  if (active.id === main) return { row: null };
  if (inspector) return { row: <Receipt item={receipt} /> };
  return { row: <Receipt item={receipt} main={main} /> };
}
