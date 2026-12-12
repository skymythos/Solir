import { Archive, GitBranch, MessageSquare, Plus, ShieldAlert, Trash2 } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { openThreadInProjectTabs } from "./workspace/projectViewMode";
import { formatThreadRuntimeBadge } from "./workspace/threadOverviewModel";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./ui/context-menu";

function resolveBadgeTestId(prefix: string, sessionId: string | undefined): string | undefined {
  if (!sessionId) return undefined;
  return `${prefix}-${sessionId}`;
}

export function ProjectHeaderTrailingBadges({
  sessionId,
  pendingApproval,
  threadCount,
  approvalLabel,
}: {
  sessionId?: string;
  pendingApproval: boolean;
  threadCount: number;
  approvalLabel: string;
}) {
  return (
    <>
      {pendingApproval && (
        <span
          aria-label={approvalLabel}
          data-testid={resolveBadgeTestId("solir-session-approval", sessionId)}
          className="inline-flex items-center rounded-full bg-[var(--warn)]/18 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-[var(--warn)]"
        >
          <ShieldAlert className="size-2.5" />
        </span>
      )}
      {threadCount > 0 && (
        <span className="rounded-full bg-secondary px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
          {threadCount}
        </span>
      )}
    </>
  );
}

export function ProjectContextMenuItems({
  proj,
  onSelectProject,
  onCreateThread,
}: {
  proj: WorkspaceProject;
  onSelectProject: () => void;
  onCreateThread: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  return (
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
  );
}

export function rowToneClass(isActive: boolean): string {
  if (isActive) {
    return "bg-foreground/[0.08] font-medium text-foreground";
  }
  return "text-foreground/78 hover:bg-foreground/[0.05] hover:text-foreground";
}

export function partitionProjectSessions(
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

function shortThreadLabel(sess: SessionSummary): string {
  if (sess.branch) {
    return sess.branch.replace(/^solir\//, "");
  }
  return sess.cli;
}

function ThreadIcon({ isWorktree }: { isWorktree: boolean }) {
  if (isWorktree) {
    return <GitBranch className="size-3 shrink-0 text-primary/80" />;
  }
  return <MessageSquare className="size-3 shrink-0 text-muted-foreground" />;
}

function SidebarThreadContextMenu({
  sess,
  isWorktree,
}: {
  sess: SessionSummary;
  isWorktree: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  return (
    <ContextMenuContent>
      <ContextMenuItem
        onSelect={() => {
          openThreadInProjectTabs(sess.id);
          void dispatch({ kind: "session.select", sessionId: sess.id });
        }}
      >
        {t("sidebar.openChat")}
      </ContextMenuItem>
      {isWorktree && (
        <ContextMenuItem
          onSelect={() =>
            void dispatch({ kind: "session.merge", sessionId: sess.id, cleanupWorktree: false })
          }
        >
          <GitBranch className="size-3.5" />
          {t("sidebar.mergeThread")}
        </ContextMenuItem>
      )}
      <ContextMenuItem
        onSelect={() =>
          void dispatch({ kind: "session.setArchived", sessionId: sess.id, archived: true })
        }
      >
        <Archive className="size-3.5" />
        {t("sidebar.archiveChat")}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        className="text-destructive focus:text-destructive"
        onSelect={() => void dispatch({ kind: "session.delete", sessionId: sess.id })}
      >
        <Trash2 className="size-3.5" />
        {t("sidebar.deleteChat")}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

export function SidebarProjectThreadRow({
  sess,
  isActive,
  unreadCount = 0,
  hasPendingApproval = false,
}: {
  sess: SessionSummary;
  isActive: boolean;
  unreadCount?: number;
  hasPendingApproval?: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const isRunning = useSlice((s) => Boolean(s.streamingBySession[sess.id]));
  const isWorktree = sess.worktreeMode === "worktree";

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={cn(
            "group relative flex h-7 w-full items-center rounded-md transition-colors",
            rowToneClass(isActive)
          )}
        >
          <button
            type="button"
            title={formatThreadRuntimeBadge(sess.cli, sess.model, sess.effort)}
            onClick={() => {
              openThreadInProjectTabs(sess.id);
              void dispatch({ kind: "session.select", sessionId: sess.id });
            }}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center justify-between gap-1.5 px-2 text-left text-[12px]"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              {unreadCount > 0 && (
                <span
                  aria-label={t("ade.unreadBadge")}
                  data-testid={`solir-session-unread-${sess.id}`}
                  className="size-1.5 shrink-0 rounded-full bg-primary"
                />
              )}
              <ThreadIcon isWorktree={isWorktree} />
              <span className="truncate text-foreground">{sess.title}</span>
              {isRunning && (
                <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />
              )}
            </span>
            <span className="flex shrink-0 items-center gap-1 transition-opacity group-hover:opacity-0">
              {hasPendingApproval && (
                <span
                  aria-label={t("ade.approvalNeededBadge")}
                  data-testid={`solir-session-approval-${sess.id}`}
                  className="inline-flex items-center gap-0.5 rounded-full bg-[var(--warn)]/18 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-[var(--warn)]"
                >
                  <ShieldAlert className="size-2.5" />
                </span>
              )}
              <span className="max-w-20 truncate font-mono text-[10px] text-muted-foreground">
                {shortThreadLabel(sess)}
              </span>
            </span>
          </button>
          <button
            type="button"
            aria-label={t("sidebar.archiveChat")}
            title={t("sidebar.archiveChat")}
            onClick={() =>
              void dispatch({
                kind: "session.setArchived",
                sessionId: sess.id,
                archived: true,
              })
            }
            className="pointer-events-none absolute top-1/2 right-1 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-background/80 hover:text-foreground"
          >
            <Archive className="size-2.5" />
          </button>
        </div>
      </ContextMenuTrigger>
      <SidebarThreadContextMenu sess={sess} isWorktree={isWorktree} />
    </ContextMenu>
  );
}
