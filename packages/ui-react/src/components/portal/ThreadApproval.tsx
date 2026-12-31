import { PortalApprovalCard } from "./PortalApprovalCard";
import { ArrowLeft, Check, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { useSlice, useDispatch } from "../../primitives/StaveContext";
import { useNativeComponentRegistered } from "../../primitives/NativeComponentRegistry";
import type { BlockStructuralDescriptor, SessionSummary } from "@solir/protocol";
import {
  isLocalSession,
  type StaveState,
  type AuthoritativeApprovalRecord as Request,
} from "@solir/stave";
import { working, workerRun, sameWorkspace } from "./workerTasks";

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

function localParticipant(state: StaveState, id: string, projectId: string) {
  const found = state.sessions.find((session) => session.id === id);
  if (found && found.projectId === projectId && !found.sideChat && isLocalSession(found))
    return found;
}

function delegatedOwner(state: StaveState, item: Request) {
  if (
    !item.sessionId ||
    !item.taskId ||
    !item.projectId ||
    item.projectId !== state.activeProjectId
  )
    return;
  const child = localParticipant(state, item.sessionId, item.projectId);
  if (!child?.parentSessionId || child.latestRun?.runId !== item.taskId) return;
  return matchingParent(state, child, item);
}

function matchingParent(state: StaveState, child: SessionSummary, item: Request) {
  const id = child.parentSessionId;
  const project = state.projects.find((p) => p.id === item.projectId);
  if (!id || !project || !isLocalSession(project)) return;
  const parent = localParticipant(state, id, project.id);
  if (!parent || !sameWorkspace(parent, child)) return;
  const tasks = state.subagentsBySession[id];
  const linked = tasks?.some(
    (task) =>
      task.parentSessionId === id &&
      task.childSessionId === item.sessionId &&
      workerRun(task) === item.taskId &&
      working(task)
  );
  if (linked) return id;
}

function currentRequest(state: StaveState, item: Request) {
  if (item.status !== "pending" || item.sessionId !== state.activeSessionId) return false;
  const session = state.sessions.find((row) => row.id === state.activeSessionId);
  if (!session) return false;
  if (item.projectId && item.projectId !== state.activeProjectId) return false;
  const run = session.latestRun?.runId;
  return !run || item.id === item.taskId || item.taskId === run;
}

export function useDirectRequest() {
  const native = useNativeComponentRegistered("solir.security-modal");
  return useSlice((s) => {
    if (native || s.activeApprovalModalId) return;
    return Object.values(s.approvalsById).find((item) => currentRequest(s, item));
  });
}

function pendingOwner(state: StaveState, item: Request, inspector: boolean) {
  if (item.status !== "pending" || !item.sessionId) return false;
  if (currentRequest(state, item)) return !inspector || !delegatedOwner(state, item);
  return !inspector && delegatedOwner(state, item) === state.activeSessionId;
}

function usePending(inspector: boolean) {
  const direct = useDirectRequest();
  const next = useSlice((s) =>
    Object.values(s.approvalsById).find((item) => pendingOwner(s, item, inspector))
  );
  const count = useSlice(
    (s) => Object.values(s.approvalsById).filter((item) => pendingOwner(s, item, inspector)).length
  );
  return { next: (!inspector && direct) || next, count };
}

function branchLabel(sessions: readonly SessionSummary[], owner?: SessionSummary) {
  if (!owner?.workspaceId || owner.branch) return owner?.branch;
  const root = sessions.find((s) => s.id === owner.workspaceId && s.projectId === owner.projectId);
  return root?.branch;
}

export function useThreadApproval(inspector = false) {
  const sid = useSlice((s) => s.activeSessionId);
  const project = useSlice((s) => s.projects.find((p) => p.id === s.activeProjectId));
  const sessions = useSlice((s) => s.sessions);
  const records = useSlice((s) => s.approvalsById);
  const modal = useSlice((s) => s.activeApprovalModalId);
  const native = useNativeComponentRegistered("solir.security-modal");
  const { next, count } = usePending(inspector);
  if (native || modal) return { row: null };
  const main = project?.mainSessionId;
  const mine = Object.values(records).filter((a) => requestOwner(a, sid, main, project?.id));
  const unbound = mine.filter((a) => !inspector && !a.sessionId && a.status === "pending");
  const request = next ?? unbound[0];
  if (!request)
    return receiptRow(
      mine,
      sessions.find((session) => session.id === sid),
      main
    );
  const owner = sessions.find((session) => session.id === request.sessionId);
  return {
    request,
    row: (
      <PortalApprovalCard
        key={request.id}
        approval={request}
        agent={owner?.cli}
        branch={branchLabel(sessions, owner)}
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
  mine: readonly Request[],
  active: SessionSummary | undefined,
  projectMain?: string
) {
  const sid = active?.id;
  const main = active?.parentSessionId || projectMain;
  const runId = active?.latestRun?.runId;
  if (!sid || sid === main || !runId) return { row: null };
  const receipt = mine.findLast(
    (a) => a.sessionId === sid && a.taskId === runId && a.status !== "pending"
  );
  if (!receipt) return { row: null };
  return { row: <Receipt item={receipt} main={main} /> };
}
