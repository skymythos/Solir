import { useTranslation } from "react-i18next";
import { Archive, FolderGit2, Plus, Trash2 } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { SidebarProjectSessionRow } from "./SidebarProjectSessionRow";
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

function sortSessionsByRecency(sessions: readonly SessionSummary[]): readonly SessionSummary[] {
  return sessions.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function ProjectHeaderRow({ proj, isActive }: { proj: WorkspaceProject; isActive: boolean }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={cn(
            "group relative flex h-8 w-full items-center gap-1 rounded-lg px-1.5 transition-colors",
            rowToneClass(isActive)
          )}
        >
          <button
            type="button"
            onClick={() => void dispatch({ kind: "project.select", projectId: proj.id })}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-[12.5px]"
          >
            <FolderGit2 className="size-3.5 shrink-0 text-primary/80" />
            <span className="truncate text-foreground">{proj.name}</span>
          </button>
          {proj.isGitRepo && <SidebarWorktreePopover proj={proj} />}
          <button
            type="button"
            aria-label={t("ade.newProjectSessionAria")}
            title={t("ade.newProjectSessionAria")}
            onClick={() =>
              void dispatch({
                kind: "session.create",
                title: t("sidebar.newChat"),
                projectId: proj.id,
              })
            }
            className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-background/80 hover:text-foreground"
          >
            <Plus className="size-3" />
          </button>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          onSelect={() => void dispatch({ kind: "project.select", projectId: proj.id })}
        >
          {t("sidebar.openProject")}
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
}: {
  proj: WorkspaceProject;
  isActive: boolean;
  sessions: readonly SessionSummary[];
}) {
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const unreadBySession = useSlice((s) => s.unreadBySession);
  const isStreaming = useSlice((s) => s.isStreaming);
  const approvalsById = useSlice((s) => s.approvalsById);

  const pendingSessionIds = new Set(
    Object.values(approvalsById)
      .filter((a) => a.status === "pending")
      .map((a) => a.sessionId)
  );

  return (
    <div className="space-y-0.5" data-testid={`solir-project-tree-${proj.id}`}>
      <ProjectHeaderRow proj={proj} isActive={isActive} />
      {sessions.length > 0 && (
        <div className="ml-3.5 space-y-0.5 border-l border-border/70 pl-2">
          {sessions.map((sess) => (
            <SidebarProjectSessionRow
              key={sess.id}
              sess={sess}
              isActive={sess.id === activeSessionId}
              unreadCount={unreadBySession[sess.id] ?? 0}
              isStreaming={isStreaming && sess.id === activeSessionId}
              hasPendingApproval={sess.pendingApproval || pendingSessionIds.has(sess.id)}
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

  const sessionsForProject = (projectId: string) => {
    const matched = sessions.filter(
      (s) =>
        !s.archived &&
        s.projectId === projectId &&
        (!query || s.title.toLowerCase().includes(query) || s.cli.toLowerCase().includes(query))
    );
    return sortSessionsByRecency(matched);
  };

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
            sessions={sessionsForProject(proj.id)}
          />
        ))}
      </div>
    </section>
  );
}
