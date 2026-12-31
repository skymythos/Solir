import { SidebarEnvironmentMenu } from "./SidebarEnvFilterBar";
import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { ProjectActivity, useActivity } from "./ProjectActivity";
import { ProjectHeaderRow } from "./SidebarProjectTreeItems";
import { SearchResultSelection } from "./SidebarSessionRow";
import { ProjectThreads, workspaceRoots } from "./WorkspaceThreads";
import { matchesProject, type SidebarProjectGroup } from "../../lib/sidebarGroups";
import {
  projectPathHint,
  partitionProjectSessionsForUi,
  type MainChatStatus,
} from "../../lib/projectSessions";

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

function useProjectActions(
  proj: WorkspaceProject,
  isActive: boolean,
  workspace: ReturnType<typeof workspaceRoots>,
  setExpanded: (value: boolean) => void
) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const finishSearch = useContext(SearchResultSelection);
  const viewKey = useSlice((s) => s.sessionViewKey);
  const inMain = useSlice(
    (s) =>
      isActive &&
      s.activeSessionId === proj.mainSessionId &&
      s.activeTab === "chat" &&
      !s.projectOverview &&
      s.workspaceLayoutMode !== "full"
  );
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
    if (!root || root.id === proj.mainSessionId)
      void dispatch({ kind: "project.select", projectId: proj.id });
    else void dispatch({ kind: "session.select", sessionId: root.id });
    if (root) void dispatch({ kind: "attention.ackSession", sessionId: root.id });
  };

  const open = (threadId: string) => {
    finishSearch?.();
    if (inMain)
      return void dispatch({ kind: "project.threads", pane: "threads", viewKey, id: threadId });
    void dispatch({ kind: "project.select", projectId: proj.id, reveal: { viewKey, threadId } });
  };
  const openTasksOverview = () => {
    reveal();
    if (!isActive) void dispatch({ kind: "project.select", projectId: proj.id });
    void dispatch({ kind: "nav.openProjectOverview", section: "threads" });
  };

  return { start, select, createThread, openTasksOverview, open };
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
      (s) =>
        (!expanded || s.id === proj.mainSessionId || s.parentSessionId) &&
        (s.pendingApproval || pending.has(s.id))
    )
  );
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
  const { mainSession, threads: matches } = partitionProjectSessionsForUi(proj, sessions, query);
  const { ids, rows, threads, children } = useActivity(proj, sessions, matches, query);
  const active = useSlice((s) => s.activeSessionId);
  const workspace = workspaceRoots(proj, sessions, active);
  const { expanded, toggle, setExpanded } = useExpansion(query, isActive, threads);
  const overview = useSlice(
    (s) => isActive && s.activeTab === "chat" && Boolean(s.projectOverview)
  );
  const mainStatus = useMainStatus(
    isActive,
    mainSession,
    useProjectPending(
      proj,
      sessions.filter((s) => !ids.has(s.id)),
      pending,
      expanded
    )
  );
  const { start, select, createThread, openTasksOverview, open } = useProjectActions(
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
        rows={children}
        open={open}
        expanded={expanded}
        onToggleExpand={toggle}
        searchParent={!matchesProject(proj, query)}
        onSelectProject={() => select(mainSession)}
        workspace={workspace && { ...workspace, start, select }}
        onCreateThread={createThread}
        onOpenOverview={openTasksOverview}
      />
      {expanded && <ProjectActivity rows={rows} open={open} />}
      {expanded && threads.length > 0 && (
        <ProjectThreads
          key={query}
          threads={threads}
          pending={pending}
          query={query}
          workspace={workspace && { roots: workspace.roots, select }}
        />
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
      <div className="mb-1 flex h-8 items-center justify-between pr-1.5 pl-2.5">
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
            <Plus className="size-4" />
          </button>
        )}
      </div>
      {groups.length === 0 && (
        <button
          type="button"
          onClick={() => void dispatch({ kind: "ui.setNewProjectDialog", open: true })}
          className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 text-left text-[12.5px] text-muted-foreground/75 transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
        >
          <Plus className="size-[14px] shrink-0 opacity-75" strokeWidth={1.7} />
          <span className="truncate">{tNat("native:sidebar.addProjectAria")}</span>
        </button>
      )}
      {groups.length > 0 && (
        <div className="space-y-0.5">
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
