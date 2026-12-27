import { GitBranch, ListChecks, MessageSquare, Plus, X } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { partitionProjectSessionsForUi } from "../../lib/projectSessions";
import { formatThreadRuntimeBadge } from "../../lib/threadOverviewModel";

function projectTabToneClass(isActive: boolean): string {
  if (isActive) {
    return "border-border-strong bg-card text-foreground shadow-xs";
  }
  return "border-transparent bg-secondary/45 text-muted-foreground hover:bg-secondary hover:text-foreground";
}

function ThreadPillIcon({ worktreeMode }: { readonly worktreeMode?: string }) {
  if (worktreeMode === "worktree") {
    return <GitBranch className="size-3 shrink-0 text-primary/80" />;
  }
  return <MessageSquare className="size-3 shrink-0 text-primary/80" />;
}

function ProjectThreadTabPill({
  thread,
  isActive,
  isRunning,
  onSelect,
  onClose,
}: {
  thread: SessionSummary;
  isActive: boolean;
  isRunning: boolean;
  onSelect: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const runtimeLabel = formatThreadRuntimeBadge(thread.cli, thread.model, thread.effort);
  return (
    <div
      className={cn(
        "inline-flex h-7 max-w-[240px] shrink-0 items-center gap-1 rounded-lg border px-2 text-xs transition-colors",
        projectTabToneClass(isActive)
      )}
    >
      <button
        type="button"
        title={runtimeLabel}
        onClick={onSelect}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
      >
        <ThreadPillIcon worktreeMode={thread.worktreeMode} />
        <span className="truncate">{thread.title}</span>
        {thread.cli && (
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{thread.cli}</span>
        )}
        {isRunning && (
          <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />
        )}
      </button>
      <button
        type="button"
        aria-label={t("projectTabs.closeTabAria")}
        title={t("projectTabs.closeTabAria")}
        onClick={onClose}
        className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground"
      >
        <X className="size-2.5" />
      </button>
    </div>
  );
}

function ProjectFixedTabs({
  isMainSelected,
  isMainRunning,
  tasksOverviewOpen,
  threadCount,
  onSelectMain,
  onOpenOverview,
}: {
  isMainSelected: boolean;
  isMainRunning: boolean;
  tasksOverviewOpen: boolean;
  threadCount: number;
  onSelectMain: () => void;
  onOpenOverview: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <button
        type="button"
        onClick={onSelectMain}
        className={cn(
          "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors",
          projectTabToneClass(isMainSelected)
        )}
      >
        <MessageSquare className="size-3 shrink-0" />
        <span>{t("projectTabs.mainSession")}</span>
        {isMainRunning && (
          <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />
        )}
      </button>

      <button
        type="button"
        onClick={onOpenOverview}
        className={cn(
          "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors",
          projectTabToneClass(tasksOverviewOpen)
        )}
      >
        <ListChecks className="size-3 shrink-0" />
        <span>{t("projectTabs.tasksOverview")}</span>
        {threadCount > 0 && (
          <span className="rounded-full bg-secondary px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
            {threadCount}
          </span>
        )}
      </button>
    </>
  );
}

export function ProjectSessionTabBar({ project }: { project: WorkspaceProject }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const sessions = useSlice((s) => s.sessions);
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const streamingBySession = useSlice((s) => s.streamingBySession);
  const tasksOverviewOpen = useSlice((s) => s.projectOverview !== null);
  const closedThreadTabs = useSlice((s) => s.closedThreadTabs);

  const { mainSession, threads } = partitionProjectSessionsForUi(project, sessions);
  const closedSet = new Set(closedThreadTabs);
  const tasks = useSlice((s) => s.subagentsBySession[activeSessionId]);
  const visibleThreads = threads.filter(
    (th) =>
      !closedSet.has(th.id) && !tasks?.some((item) => item.runId && item.childSessionId === th.id)
  );
  const isMainSelected = !tasksOverviewOpen && activeSessionId === mainSession?.id;
  const isMainRunning = Boolean(mainSession && streamingBySession[mainSession.id]);

  const handleSelectMain = () => {
    if (mainSession) {
      void dispatch({ kind: "session.select", sessionId: mainSession.id });
      return;
    }
    void dispatch({ kind: "project.select", projectId: project.id });
  };

  const handleNewThread = () => {
    void dispatch({
      kind: "session.create",
      projectId: project.id,
      title: t("thread.newThread"),
    });
  };

  return (
    <div
      data-testid="solir-project-tab-bar"
      className="solir-thin-scroll flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-border/65 bg-card/35 px-4"
    >
      <ProjectFixedTabs
        isMainSelected={isMainSelected}
        isMainRunning={isMainRunning}
        tasksOverviewOpen={tasksOverviewOpen}
        threadCount={threads.length}
        onSelectMain={handleSelectMain}
        onOpenOverview={() =>
          void dispatch({ kind: "nav.openProjectOverview", section: "threads" })
        }
      />

      {!tasksOverviewOpen && !activeSessionId && (
        <span className="shrink-0 rounded-md bg-foreground/[0.06] px-2 py-1 text-xs">
          {t("thread.newThread")}
        </span>
      )}
      {visibleThreads.map((th) => (
        <ProjectThreadTabPill
          key={th.id}
          thread={th}
          isActive={!tasksOverviewOpen && th.id === activeSessionId}
          isRunning={Boolean(streamingBySession[th.id])}
          onSelect={() => {
            void dispatch({ kind: "session.select", sessionId: th.id });
          }}
          onClose={() => {
            void dispatch({ kind: "ui.dismissThreadTab", sessionId: th.id });
            if (th.id === activeSessionId) {
              handleSelectMain();
            }
          }}
        />
      ))}

      <button
        type="button"
        aria-label={t("projectTabs.newThread")}
        title={t("projectTabs.newThread")}
        onClick={handleNewThread}
        className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
      >
        <Plus className="size-3.5" />
      </button>
    </div>
  );
}
