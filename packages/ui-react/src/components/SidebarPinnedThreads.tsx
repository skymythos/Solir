import { Check, GitCommitVertical, Pin, PinOff, ShieldAlert } from "lucide-react";
import type {
  ApprovalItem,
  DagSnapshotSummary,
  DecisionGateItem,
  SessionSummary,
} from "@solir/protocol";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { openThreadInProjectTabs, setProjectOverviewSection } from "./workspace/projectViewMode";

function pinnedThreadRowClass(isActive: boolean): string {
  if (isActive) {
    return "bg-foreground/[0.08] font-medium text-foreground";
  }
  return "text-foreground/75 hover:bg-foreground/[0.05] hover:text-foreground";
}

function collectUnresolvedGates(
  dagByProjectId: Readonly<Record<string, DagSnapshotSummary>>
): readonly DecisionGateItem[] {
  return Object.values(dagByProjectId).flatMap((snap) =>
    snap.gates.filter((gate) => !gate.resolved)
  );
}

function PinnedThreadRow({
  sess,
  index,
  isActive,
  hasUnread,
}: {
  readonly sess: SessionSummary;
  readonly index: number;
  readonly isActive: boolean;
  readonly hasUnread: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  const handleSelect = () => {
    if (sess.projectId) {
      openThreadInProjectTabs(sess.id);
    }
    void dispatch({ kind: "session.select", sessionId: sess.id });
    void dispatch({ kind: "attention.ackSession", sessionId: sess.id });
  };

  return (
    <div
      data-testid={`solir-pinned-thread-${sess.id}`}
      className={cn(
        "group relative flex h-8 w-full items-center rounded-[9px] transition-colors",
        pinnedThreadRowClass(isActive)
      )}
    >
      <button
        type="button"
        onClick={handleSelect}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 pr-7 pl-2.5 text-left text-[13px]"
      >
        <span className="flex min-w-0 items-center gap-2">
          {hasUnread && <span className="size-1.5 shrink-0 rounded-full bg-primary" />}
          <span className="min-w-0 truncate">{sess.title}</span>
        </span>
        {index < 9 && (
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground/75 transition-opacity group-hover:opacity-0">
            ⌘{index + 1}
          </span>
        )}
      </button>
      <button
        type="button"
        aria-label={t("sidebar.unpinThread")}
        title={t("sidebar.unpinThread")}
        onClick={() =>
          void dispatch({ kind: "session.setPinned", sessionId: sess.id, pinned: false })
        }
        className="pointer-events-none absolute top-1/2 right-1.5 inline-flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-foreground/[0.08] hover:text-foreground"
      >
        <PinOff className="size-3" />
      </button>
    </div>
  );
}

export function SidebarPinnedThreads() {
  const { t } = useI18n();
  const activeTab = useSlice((s) => s.activeTab);
  const sessions = useSlice((s) => s.sessions);
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const unreadBySession = useSlice((s) => s.unreadBySession);
  const pinnedSessions = sessions.filter((s) => !s.archived && s.pinned);

  if (pinnedSessions.length === 0) return null;

  return (
    <section aria-label={t("sidebar.pinnedThreads")} data-testid="solir-sidebar-pinned-threads">
      <div className="mb-1 flex items-center gap-1.5 px-2.5">
        <Pin className="size-3 text-muted-foreground/80" strokeWidth={1.7} />
        <span className="text-[11.5px] font-medium text-muted-foreground/80">
          {t("sidebar.pinnedThreads")}
        </span>
      </div>
      <div className="space-y-0.5">
        {pinnedSessions.map((sess, idx) => (
          <PinnedThreadRow
            key={sess.id}
            sess={sess}
            index={idx}
            isActive={activeTab === "chat" && sess.id === activeSessionId}
            hasUnread={Boolean(unreadBySession[sess.id])}
          />
        ))}
      </div>
    </section>
  );
}

function ApprovalInboxRow({ item }: { readonly item: ApprovalItem }) {
  const dispatch = useDispatch();
  return (
    <button
      type="button"
      data-testid={`solir-inbox-approval-${item.id}`}
      onClick={() => void dispatch({ kind: "approval.openModal", approvalId: item.id })}
      className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 text-left text-[12px] text-foreground/85 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
    >
      <ShieldAlert className="size-3 shrink-0 text-[var(--warn)]" />
      <span className="min-w-0 flex-1 truncate">{item.title}</span>
    </button>
  );
}

function GateInboxRow({ gate }: { readonly gate: DecisionGateItem }) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  const openProjectDag = () => {
    void dispatch({ kind: "project.select", projectId: gate.projectId });
    setProjectOverviewSection("dag");
    void dispatch({ kind: "orchestration.dagRefresh", projectId: gate.projectId });
  };

  const approveGate = () => {
    void dispatch({
      kind: "orchestration.gateResolve",
      projectId: gate.projectId,
      gateId: gate.id,
      approved: true,
    });
  };

  return (
    <div
      data-testid={`solir-inbox-gate-${gate.id}`}
      className="flex h-7 w-full items-center gap-1 rounded-lg px-1.5 transition-colors hover:bg-foreground/[0.06]"
    >
      <button
        type="button"
        onClick={openProjectDag}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-[12px] text-foreground/85 hover:text-foreground"
      >
        <GitCommitVertical className="size-3 shrink-0 text-[var(--warn)]" />
        <span className="min-w-0 flex-1 truncate">{gate.title || gate.prompt}</span>
        <span className="shrink-0 rounded-full bg-[var(--warn)]/15 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-[var(--warn)]">
          {t("sidebar.gatePending")}
        </span>
      </button>
      <button
        type="button"
        aria-label={t("orch.gateApprove")}
        title={t("orch.gateApprove")}
        onClick={approveGate}
        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--ok)] transition-colors hover:bg-[var(--ok)]/15"
      >
        <Check className="size-3" />
      </button>
    </div>
  );
}

export function SidebarApprovalInbox() {
  const { t } = useI18n();
  const approvalsById = useSlice((s) => s.approvalsById);
  const dagByProjectId = useSlice((s) => s.dagByProjectId);

  const pendingApprovals = Object.values(approvalsById).filter((a) => a.status === "pending");
  const unresolvedGates = collectUnresolvedGates(dagByProjectId);
  const totalCount = pendingApprovals.length + unresolvedGates.length;

  if (totalCount === 0) return null;

  return (
    <section
      aria-label={t("sidebar.approvalInbox")}
      data-testid="solir-sidebar-approval-inbox"
      className="rounded-xl border border-[var(--warn)]/25 bg-[color-mix(in_srgb,var(--warn)_6%,transparent)] p-1.5"
    >
      <div className="mb-1 flex items-center justify-between gap-2 px-1.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--warn)]">
          <ShieldAlert className="size-3" />
          <span>{t("sidebar.approvalInbox")}</span>
        </span>
        <span className="rounded-full bg-[var(--warn)]/15 px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium text-[var(--warn)]">
          {totalCount}
        </span>
      </div>
      <div className="space-y-0.5">
        {pendingApprovals.map((item) => (
          <ApprovalInboxRow key={item.id} item={item} />
        ))}
        {unresolvedGates.map((gate) => (
          <GateInboxRow key={gate.id} gate={gate} />
        ))}
      </div>
    </section>
  );
}
