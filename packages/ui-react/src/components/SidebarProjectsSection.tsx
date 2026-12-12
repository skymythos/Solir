import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, FolderGit2, FolderPlus, Plus } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import {
  ProjectContextMenuItems,
  ProjectHeaderTrailingBadges,
  rowToneClass,
  SidebarProjectThreadRow,
} from "./SidebarProjectTreeItems";
import { SidebarWorktreePopover } from "./SidebarWorktreePopover";
import { ContextMenu, ContextMenuTrigger } from "./ui/context-menu";
import {
  partitionProjectSessionsForUi,
  resolveMainChatStatus,
  setProjectTasksOverviewOpen,
  type MainChatStatus,
} from "./workspace/projectViewMode";

function ExpandChevron({ expanded }: { expanded: boolean }) {
  if (expanded) {
    return <ChevronDown className="size-3" />;
  }
  return <ChevronRight className="size-3" />;
}

function resolveUnreadTestId(sessionId: string | undefined): string | undefined {
  if (!sessionId) return undefined;
  return `solir-session-unread-${sessionId}`;
}

function ProjectHeaderRow({
  proj,
  mainSessionId,
  status,
  threadCount,
  expanded,
  onToggleExpand,
  onSelectProject,
  onCreateThread,
}: {
  proj: WorkspaceProject;
  mainSessionId?: string;
  status: MainChatStatus;
  threadCount: number;
  expanded: boolean;
  onToggleExpand: () => void;
  onSelectProject: () => void;
  onCreateThread: () => void;
}) {
  const { t } = useI18n();

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={cn(
            "group relative flex h-8 w-full items-center gap-1 rounded-lg px-1 transition-colors",
            rowToneClass(status.isMainActive)
          )}
        >
          <button
            type="button"
            aria-label={proj.name}
            onClick={onToggleExpand}
            className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center text-muted-foreground hover:text-foreground"
          >
            <ExpandChevron expanded={expanded} />
          </button>
          <button
            type="button"
            onClick={onSelectProject}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-[12.5px]"
          >
            {status.mainUnreadCount > 0 && (
              <span
                aria-label={t("ade.unreadBadge")}
                data-testid={resolveUnreadTestId(mainSessionId)}
                className="size-1.5 shrink-0 rounded-full bg-primary"
              />
            )}
            <FolderGit2 className="size-3.5 shrink-0 text-primary/80" />
            <span className="truncate text-foreground">{proj.name}</span>
            {status.mainRunning && (
              <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />
            )}
          </button>
          <ProjectHeaderTrailingBadges
            sessionId={mainSessionId}
            pendingApproval={status.mainPendingApproval}
            threadCount={threadCount}
            approvalLabel={t("ade.approvalNeededBadge")}
          />
          {proj.isGitRepo && <SidebarWorktreePopover proj={proj} />}
          <button
            type="button"
            aria-label={t("sidebar.newThread")}
            title={t("sidebar.newThread")}
            onClick={onCreateThread}
            className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-background/80 hover:text-foreground"
          >
            <Plus className="size-3" />
          </button>
        </div>
      </ContextMenuTrigger>
      <ProjectContextMenuItems
        proj={proj}
        onSelectProject={onSelectProject}
        onCreateThread={onCreateThread}
      />
    </ContextMenu>
  );
}

function SidebarProjectBranch({
  proj,
  isActive,
  sessions,
  query,
}: {
  proj: WorkspaceProject;
  isActive: boolean;
  sessions: readonly SessionSummary[];
  query: string;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const unreadBySession = useSlice((s) => s.unreadBySession);
  const approvalsById = useSlice((s) => s.approvalsById);
  const streamingBySession = useSlice((s) => s.streamingBySession);
  const { mainSession, threads } = partitionProjectSessionsForUi(proj, sessions, query);
  const [expanded, setExpanded] = useState(() => isActive || threads.length > 0);
  const mainStatus = resolveMainChatStatus({
    isProjectActive: isActive,
    activeSessionId,
    mainSession,
    threads,
    streamingBySession,
    unreadBySession,
    approvalsById,
  });

  const createThread = () => {
    setExpanded(true);
    setProjectTasksOverviewOpen(false);
    void dispatch({
      kind: "session.create",
      projectId: proj.id,
      parentSessionId: mainSession?.id,
      useWorktree: false,
      title: `Thread #${threads.length + 1}`,
    });
  };

  const selectProject = () => {
    setExpanded(true);
    setProjectTasksOverviewOpen(false);
    void dispatch({ kind: "project.select", projectId: proj.id });
  };

  const openTasksOverview = () => {
    setExpanded(true);
    if (!isActive) void dispatch({ kind: "project.select", projectId: proj.id });
    setProjectTasksOverviewOpen(true);
  };

  return (
    <div className="space-y-0.5" data-testid={`solir-project-tree-${proj.id}`}>
      <ProjectHeaderRow
        proj={proj}
        mainSessionId={mainSession?.id}
        status={mainStatus}
        threadCount={threads.length}
        expanded={expanded}
        onToggleExpand={() => setExpanded((prev) => !prev)}
        onSelectProject={selectProject}
        onCreateThread={createThread}
      />
      {expanded && threads.length > 0 && (
        <div className="ml-3.5 space-y-0.5 border-l border-border/70 pl-2">
          {threads.map((th) => {
            const hasPending = Object.values(approvalsById).some(
              (a) => a.status === "pending" && a.sessionId === th.id
            );
            return (
              <SidebarProjectThreadRow
                key={th.id}
                sess={th}
                isActive={th.id === activeSessionId}
                unreadCount={unreadBySession[th.id] ?? 0}
                hasPendingApproval={th.pendingApproval || hasPending}
              />
            );
          })}
          <button
            type="button"
            onClick={openTasksOverview}
            className="flex h-6 w-full cursor-pointer items-center px-2 text-left text-[11px] font-medium text-primary/85 transition-colors hover:text-primary"
          >
            {t("projectTabs.tasksOverview")} ({threads.length}) →
          </button>
        </div>
      )}
    </div>
  );
}

export function SidebarProjectsSection({ query }: { query: string }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const projects = useSlice((s) => s.projects);
  const sessions = useSlice((s) => s.sessions);
  const activeProjectId = useSlice((s) => s.activeProjectId);

  const visibleProjects = projects.filter((p) => {
    if (p.archived || p.executionEnv === "remote") return false;
    if (!query) return true;
    const matchProj = p.name.toLowerCase().includes(query) || p.dir.toLowerCase().includes(query);
    if (matchProj) return true;
    return sessions.some(
      (s) => !s.archived && s.projectId === p.id && s.title.toLowerCase().includes(query)
    );
  });

  return (
    <section aria-label={t("ade.projectsTree")}>
      <div className="mb-1 flex items-center justify-between pr-1 pl-2.5">
        <span className="text-[11.5px] font-medium text-muted-foreground/80">
          {t("sidebar.workspaces")}
        </span>
        <button
          type="button"
          aria-label={tNat("native:sidebar.addProjectAria")}
          onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: true })}
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-foreground/55 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <Plus className="size-3.5" strokeWidth={1.75} />
        </button>
      </div>
      {visibleProjects.length === 0 && (
        <button
          type="button"
          onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: true })}
          className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 text-left text-[12.5px] text-muted-foreground/75 transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
        >
          <FolderPlus className="size-[14px] shrink-0 opacity-75" strokeWidth={1.7} />
          <span className="truncate">{tNat("native:sidebar.noProjectsYet")}</span>
        </button>
      )}
      {visibleProjects.length > 0 && (
        <div className="space-y-1">
          {visibleProjects.map((proj) => (
            <SidebarProjectBranch
              key={proj.id}
              proj={proj}
              isActive={proj.id === activeProjectId}
              sessions={sessions}
              query={query}
            />
          ))}
        </div>
      )}
    </section>
  );
}
