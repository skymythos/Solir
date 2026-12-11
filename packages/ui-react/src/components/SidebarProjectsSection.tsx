import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Archive, ChevronDown, ChevronRight, FolderGit2, Plus, Trash2 } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { SidebarProjectMainChatRow, SidebarProjectThreadRow } from "./SidebarProjectTreeItems";
import { SidebarWorktreePopover } from "./SidebarWorktreePopover";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./ui/context-menu";

function rowToneClass(isActive: boolean): string {
  if (isActive) {
    return "bg-accent font-medium text-foreground";
  }
  return "text-muted-foreground hover:bg-secondary/65 hover:text-foreground";
}

function partitionProjectSessions(
  proj: WorkspaceProject,
  sessions: readonly SessionSummary[],
  query: string
): { mainSession: SessionSummary | undefined; threads: readonly SessionSummary[] } {
  const projSessions = sessions.filter((s) => !s.archived && s.projectId === proj.id);
  let mainSession: SessionSummary | undefined;
  if (proj.mainSessionId) {
    mainSession = projSessions.find((s) => s.id === proj.mainSessionId);
  }
  if (!mainSession) {
    mainSession = projSessions.find((s) => !s.parentSessionId && s.worktreeMode !== "worktree");
  }
  const threads = projSessions
    .filter(
      (s) =>
        s.id !== mainSession?.id &&
        (!query || s.title.toLowerCase().includes(query) || s.cli.toLowerCase().includes(query))
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { mainSession, threads };
}

function ExpandChevron({ expanded }: { expanded: boolean }) {
  if (expanded) {
    return <ChevronDown className="size-3" />;
  }
  return <ChevronRight className="size-3" />;
}

function ProjectHeaderRow({
  proj,
  isActive,
  expanded,
  onToggleExpand,
  onSelectProject,
  onCreateThread,
}: {
  proj: WorkspaceProject;
  isActive: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onSelectProject: () => void;
  onCreateThread: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={cn(
            "group relative flex h-8 w-full items-center gap-1 rounded-lg px-1 transition-colors",
            rowToneClass(isActive)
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
            <FolderGit2 className="size-3.5 shrink-0 text-primary/80" />
            <span className="truncate text-foreground">{proj.name}</span>
          </button>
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
      <ContextMenuContent>
        <ContextMenuItem onSelect={onSelectProject}>{t("sidebar.openProject")}</ContextMenuItem>
        <ContextMenuItem onSelect={onCreateThread}>
          <Plus className="size-3.5" />
          {t("sidebar.newThread")}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() =>
            void dispatch({ kind: "project.setArchived", projectId: proj.id, archived: true })
          }
        >
          <Archive className="size-3.5" />
          {t("sidebar.archiveProject")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          className="text-destructive focus:text-destructive"
          onSelect={() => void dispatch({ kind: "project.delete", projectId: proj.id })}
        >
          <Trash2 className="size-3.5" />
          {t("sidebar.deleteProject")}
        </ContextMenuItem>
      </ContextMenuContent>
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
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const unreadBySession = useSlice((s) => s.unreadBySession);
  const approvalsById = useSlice((s) => s.approvalsById);
  const { mainSession, threads } = partitionProjectSessions(proj, sessions, query);
  const [expanded, setExpanded] = useState(
    () => isActive || threads.length > 0 || Boolean(mainSession)
  );

  const pendingSessionIds = new Set(
    Object.values(approvalsById)
      .filter((a) => a.status === "pending")
      .map((a) => a.sessionId)
  );

  const createThread = () => {
    setExpanded(true);
    void dispatch({
      kind: "session.create",
      projectId: proj.id,
      parentSessionId: mainSession?.id,
      useWorktree: proj.isGitRepo,
      title: `Thread #${threads.length + 1}`,
    });
  };

  const selectProject = () => {
    setExpanded(true);
    void dispatch({ kind: "project.select", projectId: proj.id });
  };

  return (
    <div className="space-y-0.5" data-testid={`solir-project-tree-${proj.id}`}>
      <ProjectHeaderRow
        proj={proj}
        isActive={isActive}
        expanded={expanded}
        onToggleExpand={() => setExpanded((prev) => !prev)}
        onSelectProject={selectProject}
        onCreateThread={createThread}
      />
      {expanded && (mainSession || threads.length > 0) && (
        <div className="ml-3.5 space-y-0.5 border-l border-border/70 pl-2">
          {mainSession && (
            <SidebarProjectMainChatRow
              sess={mainSession}
              isActive={mainSession.id === activeSessionId}
              unreadCount={unreadBySession[mainSession.id] ?? 0}
              hasPendingApproval={
                mainSession.pendingApproval || pendingSessionIds.has(mainSession.id)
              }
            />
          )}
          {threads.map((th) => (
            <SidebarProjectThreadRow
              key={th.id}
              sess={th}
              isActive={th.id === activeSessionId}
              unreadCount={unreadBySession[th.id] ?? 0}
              hasPendingApproval={th.pendingApproval || pendingSessionIds.has(th.id)}
            />
          ))}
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
    if (p.archived) return false;
    if (!query) return true;
    const matchProj = p.name.toLowerCase().includes(query) || p.dir.toLowerCase().includes(query);
    if (matchProj) return true;
    return sessions.some(
      (s) => !s.archived && s.projectId === p.id && s.title.toLowerCase().includes(query)
    );
  });

  return (
    <section aria-label={t("ade.projectsTree")}>
      <div className="mb-1 flex items-center justify-between px-2">
        <span className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          {t("sidebar.workspaces")}
        </span>
        <button
          type="button"
          aria-label={tNat("native:sidebar.addProjectAria")}
          onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: true })}
          className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <Plus className="size-3" />
        </button>
      </div>
      <div className="space-y-2">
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
    </section>
  );
}
