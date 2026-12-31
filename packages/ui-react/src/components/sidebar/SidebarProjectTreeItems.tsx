import {
  Archive,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  ListChecks,
  Plus,
} from "lucide-react";
import type { WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch } from "../../primitives/StaveContext";
import { moveSidebarFocus } from "./useSidebarGroups";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../ui/context-menu";
import { WorkspaceMenu, type WorkspaceActions } from "./WorkspaceMenu";
import type { MainChatStatus } from "../../lib/projectSessions";

function ProjectContextMenuItems({
  proj,
  onSelectProject,
  onOpenOverview,
  onCreateThread,
}: {
  proj: WorkspaceProject;
  onOpenOverview: () => void;
  onSelectProject: () => void;
  onCreateThread: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  return (
    <ContextMenuContent>
      <ContextMenuItem onSelect={onSelectProject}>{t("sidebar.openProject")}</ContextMenuItem>
      <ContextMenuItem onSelect={onOpenOverview}>
        <ListChecks className="size-3.5" />
        {t("projectTabs.tasksOverview")}
      </ContextMenuItem>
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
    </ContextMenuContent>
  );
}

interface HeaderProps {
  workspace?: WorkspaceActions;
  grouped: boolean;
  proj: WorkspaceProject;
  pathHint?: string;
  searchParent: boolean;
  mainSessionId?: string;
  status: MainChatStatus;
  threadCount: number;
  expanded: boolean;
  overview: boolean;
  onToggleExpand: () => void;
  onOpenOverview: () => void;
  onSelectProject: () => void;
  onCreateThread: () => void;
}

function ProjectTitle({
  proj,
  pathHint,
  mainSessionId,
  status,
  onSelectProject,
  searchParent,
}: HeaderProps) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      aria-current={status.isMainActive}
      onKeyDown={moveSidebarFocus}
      data-sidebar-row="project"
      data-search-parent={searchParent || undefined}
      title={`${proj.dir} · ${t("thread.coordinator")}`}
      data-session-id={mainSessionId}
      onClick={onSelectProject}
      className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 pl-0.5 text-left text-[13px] text-foreground"
    >
      <span className="truncate font-medium">{proj.name}</span>
      {pathHint && (
        <span className="min-w-0 truncate text-[11px] text-muted-foreground">{pathHint}</span>
      )}
      {status.mainUnreadCount > 0 && (
        <span
          aria-label={t("ade.unreadBadge")}
          data-testid={mainSessionId && `solir-session-unread-${mainSessionId}`}
          className="size-1.5 shrink-0 rounded-full bg-blue-500"
        />
      )}
      {status.mainRunning && (
        <span
          aria-label={t("ade.streamingBadge")}
          className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500"
        />
      )}
      {status.mainPendingApproval && (
        <span
          aria-label={t("ade.approvalNeededBadge")}
          data-testid={mainSessionId && `solir-session-approval-${mainSessionId}`}
          className="size-1.5 shrink-0 rounded-full bg-[var(--warn)]"
        />
      )}
    </button>
  );
}

function ProjectToggle({ proj, expanded, onToggleExpand }: HeaderProps) {
  const FolderIcon = (expanded && FolderOpen) || Folder;
  const Chevron = (expanded && ChevronDown) || ChevronRight;
  return (
    <button
      type="button"
      aria-label={proj.name}
      aria-expanded={expanded}
      onClick={onToggleExpand}
      className="inline-flex size-[26px] shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground/70 hover:bg-foreground/[0.06]"
    >
      <FolderIcon className="size-4 group-hover:hidden group-focus-within:hidden [@media(hover:none)]:hidden" />
      <Chevron className="hidden size-4 group-hover:block group-focus-within:block [@media(hover:none)]:block" />
    </button>
  );
}

export function ProjectHeaderRow(props: HeaderProps) {
  const {
    proj,
    status,
    threadCount,
    expanded,
    overview,
    onOpenOverview,
    onSelectProject,
    onCreateThread,
  } = props;
  const { t } = useI18n();

  const selected = (status.isMainActive && !(props.grouped && expanded)) || overview;
  const actionClass =
    "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.07] hover:text-foreground";
  const reveal =
    "absolute right-1.5 pointer-events-none opacity-0 group-hover:static group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:static group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:static [@media(hover:none)]:opacity-100";
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={cn(
            "group relative flex h-8 w-full items-center gap-0.5 rounded-lg px-1.5 transition-colors",
            selected && "bg-foreground/[0.09]",
            !selected && "hover:bg-foreground/[0.05]"
          )}
        >
          <ProjectToggle {...props} />
          <ProjectTitle {...props} />
          {!expanded && threadCount > 0 && (
            <span className="px-1 text-[11px] tabular-nums text-muted-foreground group-hover:hidden group-focus-within:hidden [@media(hover:none)]:hidden">
              {threadCount}
            </span>
          )}
          <button
            type="button"
            aria-label={t("projectTabs.tasksOverview")}
            title={t("projectTabs.tasksOverview")}
            aria-pressed={overview}
            onClick={onOpenOverview}
            className={cn(actionClass, !overview && reveal)}
          >
            <ListChecks className="size-[15px]" />
          </button>
          <ProjectAddButton {...props} className={actionClass} />
        </div>
      </ContextMenuTrigger>
      <ProjectContextMenuItems
        proj={proj}
        onSelectProject={onSelectProject}
        onOpenOverview={onOpenOverview}
        onCreateThread={onCreateThread}
      />
    </ContextMenu>
  );
}

function ProjectAddButton({
  proj,
  workspace,
  onCreateThread,
  className,
}: HeaderProps & { className: string }) {
  const { t } = useI18n();
  if (workspace) return <WorkspaceMenu project={proj} actions={workspace} />;
  return (
    <button
      type="button"
      aria-label={t("sidebar.newThread")}
      data-testid={`project-new-thread-${proj.id}`}
      title={t("sidebar.newThread")}
      onClick={onCreateThread}
      className={className}
    >
      <Plus className="size-[15px]" />
    </button>
  );
}
