import { moveSidebarFocus } from "./useSidebarGroups";
import type { FavoriteTab } from "../../lib/sidebarGroups";
import { Check, GitCommitVertical, PinOff, ShieldAlert, PanelsTopLeft } from "lucide-react";
import type {
  ApprovalItem,
  DagSnapshotSummary,
  DecisionGateItem,
  SessionSummary,
} from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { SidebarSessionRow } from "./SidebarSessionRow";

function collectUnresolvedGates(
  dagByProjectId: Readonly<Record<string, DagSnapshotSummary>>
): readonly DecisionGateItem[] {
  return Object.values(dagByProjectId).flatMap((snap) =>
    snap.gates.filter((gate) => !gate.resolved)
  );
}

function SidebarFavorites({ favorites }: { favorites: readonly FavoriteTab[] }) {
  const graph = useStaveGraph();
  const dispatch = useDispatch();
  const { t } = useI18n();
  const active = useSlice(
    (s) => s.activeTab === "chat" && s.workbenchOpen && s.activeWorkspaceTabId
  );
  const key = useSlice((s) => s.sessionViewKey);
  const select = (tab: FavoriteTab) => {
    if (key !== tab.viewKey || graph.getState().activeTab !== "chat") {
      void dispatch({ kind: "session.select", sessionId: tab.sessionId });
    }
    if (graph.getState().sessionViewKey === tab.viewKey)
      void dispatch({ kind: "workspaceTab.select", tabId: tab.id });
  };
  return (
    <>
      {favorites.map((tab) => (
        <div
          key={JSON.stringify([tab.viewKey, tab.id])}
          className="group relative flex h-[30px] items-center"
        >
          <button
            type="button"
            onKeyDown={moveSidebarFocus}
            data-sidebar-row="resource"
            data-owner={tab.sessionId}
            title={`${tab.sessionTitle} · ${tab.title}`}
            data-testid={`solir-favorite-${tab.id}`}
            aria-pressed={key === tab.viewKey && active === tab.id}
            onClick={() => select(tab)}
            className={cn(
              "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[9px] pr-7 pl-2.5 text-left text-[13px] text-foreground/75 hover:bg-foreground/[0.05]",
              key === tab.viewKey && active === tab.id && "bg-foreground/[0.07]"
            )}
          >
            <PanelsTopLeft className="size-3.5 shrink-0" />
            <span className="truncate">{tab.title}</span>
          </button>
          <button
            type="button"
            className="absolute right-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-md opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-foreground/[0.08]"
            aria-label={t("tabs.unpinAria")}
            title={t("tabs.unpinAria")}
            onClick={() =>
              void dispatch({
                kind: "workspaceTab.setPinned",
                tabId: tab.id,
                viewKey: tab.viewKey,
                pinned: false,
              })
            }
          >
            <PinOff className="size-3.5" />
          </button>
        </div>
      ))}
    </>
  );
}

export function SidebarPinnedThreads({
  sessions,
  favorites,
  pending,
}: {
  sessions: readonly SessionSummary[];
  favorites: readonly FavoriteTab[];
  pending: ReadonlySet<string>;
}) {
  const { t } = useI18n();
  if (!sessions.length && !favorites.length) return null;
  return (
    <section aria-label={t("ade.pinnedSection")} data-testid="solir-sidebar-pinned-threads">
      <h2 className="flex h-7 items-center px-2.5 text-xs font-medium text-muted-foreground">
        {t("ade.pinnedSection")}
      </h2>
      <div className="space-y-0.5">
        {sessions.map((sess, index) => (
          <SidebarSessionRow
            key={sess.id}
            sess={sess}
            source="pinned"
            pending={pending.has(sess.id)}
            index={index}
          />
        ))}
        <SidebarFavorites favorites={favorites} />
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
    void dispatch({ kind: "nav.openProjectOverview", section: "dag" });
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

  const active = useSlice((s) => s.activeSessionId);
  const sessions = useSlice((s) => s.sessions);
  const projects = useSlice((s) => s.projects);
  const pendingApprovals = Object.values(approvalsById).filter(
    (a) =>
      a.status === "pending" &&
      (!active ||
        (!a.sessionId &&
          a.projectId &&
          !projects.some((p) => p.id === a.projectId && p.mainSessionId)) ||
        (a.sessionId &&
          a.sessionId !== active &&
          !sessions.some((s) => s.id === a.sessionId && !s.archived && s.projectId)))
  );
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
