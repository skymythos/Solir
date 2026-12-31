import { useState } from "react";
import { ChevronDown, ChevronUp, GitBranch } from "lucide-react";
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

interface WorkspaceSelection {
  readonly roots: readonly SessionSummary[];
  readonly select: (root: SessionSummary) => void;
}

interface ChatRowProps {
  readonly session: SessionSummary;
  readonly pending: boolean;
  readonly workspace?: WorkspaceSelection;
}

function IsolatedChat({
  session,
  pending,
  select,
}: Omit<ChatRowProps, "workspace"> & Pick<WorkspaceSelection, "select">) {
  const { t } = useI18n();
  const active = useSlice(
    (s) => s.activeTab === "chat" && !s.projectOverview && s.activeSessionId === session.id
  );
  const activity = useThreadActivity({ source: "project", sess: session, pending });
  const title =
    (session.eventCount && session.title) ||
    session.branch ||
    session.title ||
    t("workspaceMenu.chat");
  const location = [session.branch, t("workspaceMenu.isolated")].filter(Boolean).join(" ");
  return (
    <button
      type="button"
      data-sidebar-row="project"
      data-session-id={session.id}
      aria-current={active}
      aria-label={[title, t("workspaceMenu.isolated")].join(" ")}
      title={[location, session.worktreePath].filter(Boolean).join(" · ")}
      onKeyDown={moveSidebarFocus}
      onClick={() => select(session)}
      className={cn(
        "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg pr-3 pl-5 text-left text-[13px] hover:bg-foreground/5",
        active && "bg-foreground/[0.07] font-medium",
        !active && "text-muted-foreground"
      )}
    >
      <GitBranch className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{title}</span>
      {activity && (
        <span className={cn("ml-auto flex shrink-0", activity.tone)} title={activity.label}>
          {activity.icon}
        </span>
      )}
    </button>
  );
}

function ChatRow({ session, pending, workspace }: ChatRowProps) {
  const root = workspace?.roots.find((item) => item.id === session.workspaceId);
  if (workspace && root?.id === session.id)
    return <IsolatedChat session={session} pending={pending} select={workspace.select} />;
  let workspaceLabel;
  if (root?.branch && root.workspaceId === root.id)
    workspaceLabel = (
      <span className="max-w-[38%] truncate text-[11px] text-muted-foreground" title={root.branch}>
        {root.branch}
      </span>
    );
  return (
    <SidebarSessionRow
      source="project"
      sess={session}
      pending={pending}
      workspaceLabel={workspaceLabel}
    />
  );
}

export function ProjectThreads({
  threads,
  query,
  pending,
  workspace,
}: {
  threads: readonly SessionSummary[];
  query: string;
  workspace?: WorkspaceSelection;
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
        <ChatRow key={th.id} session={th} pending={pending.has(th.id)} workspace={workspace} />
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
