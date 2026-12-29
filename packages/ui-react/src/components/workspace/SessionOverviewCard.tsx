import { useProcessMonitor } from "../../primitives/useProcessMonitor";
import { useState } from "react";
import {
  ChevronRight,
  FileDiff,
  FileText,
  Puzzle,
  GitPullRequest,
  X,
  Activity,
} from "lucide-react";
import { useSessionOverview } from "../useSessionOverview";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import {
  FlatOverviewRow,
  OverviewHeaderOverflow,
  ThreadsFooterSection,
} from "./SessionOverviewSections";

function renderDiffInline(diffCount: number, added: number, deleted: number) {
  if (diffCount <= 0) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] font-normal tabular-nums">
      <span className="text-[var(--ok)]">+{added}</span>
      <span className="text-destructive">-{deleted}</span>
    </span>
  );
}

function renderCountInline(count: number) {
  if (count <= 0) return null;
  return (
    <span className="rounded-full bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground tabular-nums">
      {count}
    </span>
  );
}

import { SideChatList } from "../conversation/SideChatSummary";
import type { WorkbenchTab } from "@solir/stave";
import {
  SummaryPlan,
  SummaryResources,
  SummaryAgents,
  EnvironmentDetails,
} from "../conversation/SummaryActivity";

export function SessionOverviewCard({
  onNavigate,
  embedded,
  compact,
}: {
  readonly onNavigate?: () => void;
  readonly embedded?: boolean;
  readonly compact?: boolean;
} = {}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const approvalsById = useSlice((s) => s.approvalsById);
  const sid = useSlice((s) => s.activeSessionId);
  const isStreaming = useSlice((s) => s.isStreaming);
  const [threadsExpanded, setThreadsExpanded] = useState(true);

  const overview = useSessionOverview();
  const threads = overview.threads.filter((x) => x.id !== sid);
  const pendingApprovals = Object.values(approvalsById).filter(
    (a) => a.status === "pending" && a.sessionId === sid
  ).length;
  const openTab = (tab: WorkbenchTab) => {
    void dispatch({ kind: "ui.setWorkbenchTab", tab });
    onNavigate?.();
  };

  let dragRegion: "deep" | undefined;
  let headerClass = "flex items-center justify-between px-3.5 pb-1.5 pt-2.5";
  if (!embedded && !compact) {
    dragRegion = "deep";
    headerClass =
      "solir-macos-drag-strip flex select-none items-center justify-between px-3.5 pb-1.5 pt-2.5";
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-card">
      <div data-tauri-drag-region={dragRegion} className={headerClass}>
        <span className="inline-flex flex-1 items-center gap-1.5 text-sm font-medium">
          {t("activity.summary")}
          {isStreaming && <span className="size-1.5 rounded-full bg-[var(--ok)]" />}
        </span>
        <OverviewHeaderOverflow
          pendingApprovals={pendingApprovals}
          onSideChat={() => {
            void dispatch({ kind: "sidechat.open" });
            onNavigate?.();
          }}
          onApprovals={() => openTab("tasks")}
          onPlugins={() => void dispatch({ kind: "nav.setTab", tab: "market" })}
        />
        {!embedded && (
          <button
            type="button"
            aria-label={t("common.close")}
            className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
            onClick={() => void dispatch({ kind: "ui.toggleSummary", open: false })}
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
      <div className="solir-thin-scroll min-h-0 flex-1 overflow-y-auto">
        <SummaryPlan />
        <OverviewTools openTab={openTab} mcpCount={overview.mcpUsage.length} />
        <SummaryResources group="outputs" close={onNavigate} />
        <SummaryResources group="sources" close={onNavigate} />
        <SideChatList close={onNavigate} />
        <SummaryAgents />
        {(threads.length > 0 || pendingApprovals > 0) && (
          <ThreadsFooterSection
            threads={threads}
            expanded={threadsExpanded}
            pendingApprovals={pendingApprovals}
            onToggleExpand={() => {
              if (threads.length > 0) setThreadsExpanded((prev) => !prev);
            }}
            onOpenApprovals={() => openTab("tasks")}
            onOpenThread={(th) => {
              onNavigate?.();
              void dispatch({ kind: "session.select", sessionId: th.id });
            }}
          />
        )}
        <EnvironmentDetails />
      </div>
    </div>
  );
}

function OverviewTools({
  openTab,
  mcpCount,
}: {
  openTab: (tab: WorkbenchTab) => void;
  mcpCount: number;
}) {
  const { t } = useI18n();
  const diffs = useSlice((s) => s.diffs);
  const workbenchOpen = useSlice((s) => s.workbenchOpen);
  const workbenchTab = useSlice((s) => s.workbenchTab);
  const added = diffs.reduce((acc, d) => acc + d.added, 0);
  const deleted = diffs.reduce((acc, d) => acc + d.deleted, 0);
  const pr = useSlice((s) => s.pullRequest?.data?.status?.number ?? s.githubPrStatus?.number ?? 0);
  const count = useSlice(
    (s) => s.processesBySession[s.activeSessionId]?.snapshot?.processes.length ?? 0
  );
  const monitor = useProcessMonitor(!(workbenchOpen && workbenchTab === "processes"));
  return (
    <>
      {" "}
      <h3 className="px-4 py-1 text-xs font-medium text-muted-foreground">
        {t("sessionOverview.title")}
      </h3>
      <div ref={monitor} className="space-y-0.5 px-1.5 pb-2">
        <FlatOverviewRow
          icon={<FileDiff className="size-4" />}
          label={t("workbench.review")}
          active={workbenchOpen && workbenchTab === "diff"}
          inline={renderDiffInline(diffs.length, added, deleted)}
          onClick={() => openTab("diff")}
        />
        <FlatOverviewRow
          icon={<GitPullRequest className="size-4" />}
          label={t("activity.pr")}
          inline={pr > 0 && <span className="text-xs text-muted-foreground">#{pr}</span>}
          active={workbenchOpen && workbenchTab === "pull-request"}
          onClick={() => openTab("pull-request")}
        />
        <FlatOverviewRow
          icon={<Activity className="size-4" />}
          label={t("activity.processes")}
          inline={renderCountInline(count)}
          active={workbenchOpen && workbenchTab === "processes"}
          onClick={() => openTab("processes")}
        />
        <FlatOverviewRow
          icon={<FileText className="size-4" />}
          label={t("workbench.files")}
          active={workbenchOpen && workbenchTab === "files"}
          onClick={() => openTab("files")}
        />
        <FlatOverviewRow
          icon={<Puzzle className="size-4" />}
          label={t("sessionOverview.mcp")}
          inline={renderCountInline(mcpCount)}
          trailing={<ChevronRight className="size-3.5 text-muted-foreground/60" />}
          active={workbenchOpen && workbenchTab === "mcp"}
          onClick={() => openTab("mcp")}
        />
      </div>
    </>
  );
}
