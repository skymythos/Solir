import { SidebarEnvironmentMenu } from "./SidebarEnvFilterBar";
import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderPlus } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { ProjectHeaderRow } from "./SidebarProjectTreeItems";
import { SearchResultSelection } from "./SidebarSessionRow";
import { ProjectThreads, workspaceRoots, WorkspaceRows } from "./WorkspaceThreads";
import { matchesProject, type SidebarProjectGroup } from "../../lib/sidebarGroups";
import { partitionProjectSessionsForUi, type MainChatStatus } from "../../lib/projectSessions";

function useMainStatus(
  isActive: boolean,
  main: SessionSummary | undefined,
  pending: boolean
): MainChatStatus {
  const id = main?.id ?? "";
  const active = useSlice((s) => s.activeSessionId);
  const fromPinned = useSlice((s) => s.sidebarPinnedSessionId === s.activeSessionId);
  const chat = useSlice((s) => s.activeTab === "chat" && !s.projectOverview);
  return {
    isMainActive:
      chat && isActive && Boolean(active) && active === id && !(main?.pinned && fromPinned),
    mainRunning: useSlice((s) => Boolean(s.streamingBySession[id])),
    mainUnreadCount: useSlice((s) => s.unreadBySession[id] ?? 0),
    mainPendingApproval: pending,
  };
}

function projectPathHint(project: WorkspaceProject, groups: readonly SidebarProjectGroup[]) {
  const peers = groups.filter(
    ({ project: other }) => other.name === project.name && other.id !== project.id
  );
  if (!peers.length) return;
  const parts = project.dir.split("/").filter(Boolean);
  if (parts.at(-1) === project.name) parts.pop();
  for (let depth = 1; depth <= parts.length; depth++) {
    const suffix = parts.slice(-depth).join("/");
    if (
      !peers.some(
        ({ project: other }) =>
          other.dir.endsWith("/" + suffix + "/" + project.name) || other.dir.endsWith("/" + suffix)
      )
    )
      return suffix;
  }
  return project.dir;
}

function useProjectActions(
  proj: WorkspaceProject,
  isActive: boolean,
  workspace: ReturnType<typeof workspaceRoots>,
  setExpanded: (value: boolean) => void
) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const finishSearch = useContext(SearchResultSelection);
  const reveal = () => {
    finishSearch?.();
    setExpanded(true);
  };
  const start = (target: { branch: string } | { id: string }) => {
    reveal();
    return dispatch({ kind: "session.workspace", projectId: proj.id, target });
  };
  const createThread = () => {
    if (workspace?.current) return void start({ id: workspace.current.id });
    if (workspace) return;
    reveal();
    const title = t("thread.newThread");
    void dispatch({ kind: "session.create", projectId: proj.id, title });
  };

  const select = (root?: SessionSummary) => {
    reveal();
    if (!root) return void dispatch({ kind: "project.select", projectId: proj.id });
    void dispatch({ kind: "session.select", sessionId: root.id });
    void dispatch({ kind: "attention.ackSession", sessionId: root.id });
  };

  const openTasksOverview = () => {
    reveal();
    if (!isActive) void dispatch({ kind: "project.select", projectId: proj.id });
    void dispatch({ kind: "nav.openProjectOverview", section: "threads" });
  };

  return { start, select, createThread, openTasksOverview };
}

function useExpansion(query: string, isActive: boolean, threads: readonly SessionSummary[]) {
  const [opened, setExpanded] = useState<boolean | undefined>();
  const [collapsedQuery, setCollapsedQuery] = useState("");
  let expanded = opened ?? (isActive || threads.length > 0);
  if (query) expanded = collapsedQuery !== query;
  const toggle = () => {
    if (!query) return setExpanded(!expanded);
    if (expanded) return setCollapsedQuery(query);
    setCollapsedQuery("");
  };
  return { expanded, toggle, setExpanded };
}

function useProjectPending(
  proj: WorkspaceProject,
  sessions: readonly SessionSummary[],
  pending: ReadonlySet<string>,
  expanded: boolean
) {
  const projectPending = useSlice((s) =>
    Object.values(s.approvalsById).some(
      (a) =>
        !a.sessionId && a.status === "pending" && (a.projectId ?? s.activeProjectId) === proj.id
    )
  );
  return (
    projectPending ||
    sessions.some(
      (s) => (!expanded || s.id === proj.mainSessionId) && (s.pendingApproval || pending.has(s.id))
    )
  );
}
function hasWorkspaces(threads: readonly SessionSummary[], query: string) {
  return !query && threads.some((thread) => !!thread.workspaceId);
}

function SidebarProjectBranch({
  proj,
  pathHint,
  isActive,
  sessions,
  pending,
  query,
}: {
  proj: WorkspaceProject;
  pathHint?: string;
  isActive: boolean;
  sessions: readonly SessionSummary[];
  pending: ReadonlySet<string>;
  query: string;
}) {
  const { mainSession, threads } = partitionProjectSessionsForUi(proj, sessions, query);
  const active = useSlice((s) => s.activeSessionId);
  const workspace = workspaceRoots(proj, sessions, active);
  const grouped = !!workspace && hasWorkspaces(threads, query);
  const { expanded, toggle, setExpanded } = useExpansion(query, isActive, threads);
  const overview = useSlice(
    (s) => isActive && s.activeTab === "chat" && Boolean(s.projectOverview)
  );
  const mainStatus = useMainStatus(
    isActive,
    mainSession,
    useProjectPending(proj, sessions, pending, expanded)
  );
  const { start, select, createThread, openTasksOverview } = useProjectActions(
    proj,
    isActive,
    workspace,
    setExpanded
  );

  return (
    <div data-testid={`solir-project-tree-${proj.id}`}>
      <ProjectHeaderRow
        proj={proj}
        pathHint={pathHint}
        mainSessionId={mainSession?.id}
        status={mainStatus}
        overview={overview}
        threadCount={threads.length}
        expanded={expanded}
        onToggleExpand={toggle}
        searchParent={threads.length > 0 && !matchesProject(proj, query)}
        onSelectProject={() => select(mainSession)}
        workspace={workspace && { ...workspace, start, select }}
        grouped={grouped}
        onCreateThread={createThread}
        onOpenOverview={openTasksOverview}
      />
      {expanded && grouped && (
        <WorkspaceRows
          project={proj}
          roots={workspace.roots}
          threads={threads}
          pending={pending}
          select={select}
        />
      )}
      {expanded && !grouped && threads.length > 0 && (
        <ProjectThreads key={query} threads={threads} pending={pending} query={query} />
      )}
    </div>
  );
}

export function SidebarProjectsSection({
  groups,
  query,
  pending,
}: {
  groups: readonly SidebarProjectGroup[];
  query: string;
  pending: ReadonlySet<string>;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  if (query && !groups.length) return null;

  return (
    <section aria-label={t("ade.projectsTree")}>
      <div className="flex h-7 items-center justify-between pr-1.5 pl-2.5">
        <span className="text-xs font-medium text-muted-foreground">{t("sidebar.workspaces")}</span>
        <SidebarEnvironmentMenu />
        {groups.length > 0 && (
          <button
            type="button"
            aria-label={tNat("native:sidebar.addProjectAria")}
            title={tNat("native:sidebar.addProjectAria")}
            onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: true })}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-foreground/55 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
          >
            <FolderPlus className="size-4" />
          </button>
        )}
      </div>
      {groups.length === 0 && (
        <button
          type="button"
          onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: true })}
          className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 text-left text-[12.5px] text-muted-foreground/75 transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
        >
          <FolderPlus className="size-[14px] shrink-0 opacity-75" strokeWidth={1.7} />
          <span className="truncate">{tNat("native:sidebar.addProjectAria")}</span>
        </button>
      )}
      {groups.length > 0 && (
        <div className="space-y-1">
          {groups.map(({ project: proj, sessions }) => (
            <SidebarProjectBranch
              key={proj.id}
              proj={proj}
              pathHint={projectPathHint(proj, groups)}
              isActive={proj.id === activeProjectId}
              sessions={sessions}
              pending={pending}
              query={query}
            />
          ))}
        </div>
      )}
    </section>
  );
}
