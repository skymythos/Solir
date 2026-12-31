import { useState } from "react";
import { ChevronDown, ChevronUp, FolderOpen, GitBranch, MessageSquare } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { projectWorkspaceRoot } from "@solir/stave";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { heldOrder } from "../../lib/sidebarGroups";
import { useSlice } from "../../primitives/StaveContext";
import { SidebarSessionRow, useThreadActivity } from "./SidebarSessionRow";
import { moveSidebarFocus } from "./useSidebarGroups";

const collapsedThreads = 5;

export function workspaceRoots(
  project: WorkspaceProject,
  sessions: readonly SessionSummary[],
  activeId: string
) {
  const location = {
    activeProjectId: project.id,
    activeSessionId: project.mainSessionId ?? "",
    projects: [project],
    sessions,
  };
  const main = projectWorkspaceRoot(location);
  if (!main || main.id !== project.mainSessionId) return;
  const named = sessions
    .filter((row) => row.workspaceId === row.id && projectWorkspaceRoot(location, row) === row)
    .toSorted((a, b) => (a.branch ?? a.id).localeCompare(b.branch ?? b.id));
  const roots = [main, ...named];
  const active = sessions.find((row) => row.id === activeId);
  let current: SessionSummary | undefined = main;
  if (active?.workspaceId) current = projectWorkspaceRoot(location, active);
  return { roots, current };
}

interface WorkspaceRowsProps {
  readonly project: WorkspaceProject;
  readonly roots: readonly SessionSummary[];
  readonly threads: readonly SessionSummary[];
  readonly pending: ReadonlySet<string>;
  readonly select: (root: SessionSummary) => void;
}

interface RootProps {
  readonly project: WorkspaceProject;
  readonly root: SessionSummary;
  readonly select: (root: SessionSummary) => void;
  readonly pending: boolean;
}

function RootChat({ project, root, select, pending }: RootProps) {
  const { t } = useI18n();
  const activity = useThreadActivity({ source: "project", sess: root, pending });
  let title = root.title;
  if (!title || title === project.name || title === root.branch)
    title = (root.eventCount > 0 && root.title) || t("workspaceMenu.chat");
  return (
    <button
      type="button"
      data-sidebar-row="project"
      data-session-id={root.id}
      title={title}
      onKeyDown={moveSidebarFocus}
      onClick={() => select(root)}
      className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-lg pr-3 pl-5 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
    >
      <MessageSquare className="size-3 shrink-0" />
      <span className="truncate">{title}</span>
      {activity && (
        <span className={cn("ml-auto flex shrink-0", activity.tone)} title={activity.label}>
          {activity.icon}
        </span>
      )}
    </button>
  );
}

function heading(project: WorkspaceProject, root: SessionSummary) {
  const original = root.id === project.mainSessionId;
  const Icon = (original && FolderOpen) || GitBranch;
  const name = (original && project.branch) || root.branch || project.name;
  const testId = (original && "go-main") || "go-" + root.id;
  return { original, Icon, name, testId };
}

function RootHeading({ project, root, select }: Omit<RootProps, "pending">) {
  const { t } = useI18n();
  const active = useSlice((s) => s.activeSessionId);
  const { original, Icon, name, testId } = heading(project, root);
  return (
    <button
      type="button"
      data-testid={testId}
      data-workspace-id={root.id}
      data-branch={name}
      data-sidebar-row="workspace"
      aria-label={[
        name,
        (original && t("workspaceMenu.original")) || t("workspaceMenu.isolated"),
      ].join(" ")}
      aria-current={active === root.id}
      title={root.worktreePath ?? project.dir}
      onClick={() => select(root)}
      onKeyDown={moveSidebarFocus}
      className={cn(
        "flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[13px] hover:bg-foreground/5",
        active === root.id && "bg-foreground/10"
      )}
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate font-medium">{name}</span>
      <span className="ml-auto shrink-0 text-[10.5px] text-muted-foreground">
        {(original && t("workspaceMenu.original")) || t("workspaceMenu.isolatedShort")}
      </span>
    </button>
  );
}

export function WorkspaceRows({ project, roots, threads, pending, select }: WorkspaceRowsProps) {
  const groups = new Map<string, SessionSummary[]>(roots.map((root) => [root.id, []]));
  const remaining: SessionSummary[] = [];
  for (const chat of threads) {
    const group = groups.get(chat.workspaceId ?? "");
    if (!group) remaining.push(chat);
    else if (chat.workspaceId !== chat.id) group.push(chat);
  }
  return (
    <>
      <div className="mt-1 ml-3 border-l border-border pl-1.5">
        {roots.map((root) => (
          <div key={root.id} className="mb-2">
            <RootHeading project={project} root={root} select={select} />
            <RootChat
              project={project}
              root={root}
              select={select}
              pending={pending.has(root.id)}
            />
            <ProjectThreads threads={groups.get(root.id) ?? []} pending={pending} query="" />
          </div>
        ))}
      </div>
      {remaining.length > 0 && <ProjectThreads threads={remaining} pending={pending} query="" />}
    </>
  );
}

export function ProjectThreads({
  threads,
  query,
  pending,
}: {
  threads: readonly SessionSummary[];
  query: string;
  pending: ReadonlySet<string>;
}) {
  const { t } = useI18n();
  const waiting = useSlice((s) => s.pendingUserInputBySession);
  const streaming = useSlice((s) => s.streamingBySession);
  const active = useSlice((s) => s.activeSessionId);
  const [held, setHeld] = useState<readonly string[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const compact = threads.filter(
    (thread, index) =>
      index < collapsedThreads ||
      thread.id === active ||
      thread.pendingApproval ||
      pending.has(thread.id) ||
      waiting[thread.id] ||
      streaming[thread.id]
  );
  let visible: readonly SessionSummary[] = compact;
  if (showAll || query) visible = threads;
  const rows = heldOrder(threads, visible, held);
  const remaining = threads.length - rows.length;
  let MoreIcon = ChevronDown;
  let moreLabel = t("sidebar.showMore", { value: remaining });
  if (showAll) {
    MoreIcon = ChevronUp;
    moreLabel = t("sidebar.showLess");
  }
  return (
    <div
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") setHeld(visible.map((thread) => thread.id));
      }}
      onPointerLeave={() => setHeld(null)}
      onPointerCancel={() => setHeld(null)}
    >
      {rows.map((th) => (
        <SidebarSessionRow key={th.id} source="project" sess={th} pending={pending.has(th.id)} />
      ))}
      {!query && (remaining > 0 || (showAll && compact.length < threads.length)) && (
        <button
          type="button"
          aria-expanded={showAll}
          onClick={() => {
            setHeld(null);
            setShowAll(!showAll);
          }}
          className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-lg pl-9 text-xs text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground"
        >
          {moreLabel}
          <MoreIcon className="size-3.5" />
        </button>
      )}
    </div>
  );
}
