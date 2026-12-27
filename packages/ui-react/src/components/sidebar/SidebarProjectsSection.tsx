import { SidebarEnvironmentMenu } from "./SidebarEnvFilterBar";
import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, FolderPlus } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { ProjectHeaderRow } from "./SidebarProjectTreeItems";
import { SearchResultSelection, SidebarSessionRow } from "./SidebarSessionRow";
import { heldOrder, matchesProject, type SidebarProjectGroup } from "../../lib/sidebarGroups";
import { partitionProjectSessionsForUi, type MainChatStatus } from "../../lib/projectSessions";

const collapsedThreads = 5;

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

function ProjectThreads({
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
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { mainSession, threads } = partitionProjectSessionsForUi(proj, sessions, query);
  const [opened, setExpanded] = useState<boolean | undefined>();
  const [collapsedQuery, setCollapsedQuery] = useState("");
  let expanded = opened ?? (isActive || threads.length > 0);
  if (query) expanded = collapsedQuery !== query;
  const toggle = () => {
    if (!query) return setExpanded(!expanded);
    if (expanded) return setCollapsedQuery(query);
    setCollapsedQuery("");
  };
  const overview = useSlice(
    (s) => isActive && s.activeTab === "chat" && Boolean(s.projectOverview)
  );
  const projectPending = useSlice((s) =>
    Object.values(s.approvalsById).some(
      (a) =>
        !a.sessionId && a.status === "pending" && (a.projectId ?? s.activeProjectId) === proj.id
    )
  );
  const mainStatus = useMainStatus(
    isActive,
    mainSession,
    projectPending ||
      sessions.some(
        (s) =>
          (!expanded || s.id === proj.mainSessionId) && (s.pendingApproval || pending.has(s.id))
      )
  );

  const finishSearch = useContext(SearchResultSelection);
  const createThread = () => {
    finishSearch?.();
    setExpanded(true);
    const title = t("thread.newThread");
    void dispatch({ kind: "session.create", projectId: proj.id, title });
  };

  const selectProject = () => {
    finishSearch?.();
    setExpanded(true);
    if (mainSession) {
      void dispatch({ kind: "session.select", sessionId: mainSession.id });
      void dispatch({ kind: "attention.ackSession", sessionId: mainSession.id });
      return;
    }
    void dispatch({ kind: "project.select", projectId: proj.id });
  };

  const openTasksOverview = () => {
    finishSearch?.();
    setExpanded(true);
    if (!isActive) void dispatch({ kind: "project.select", projectId: proj.id });
    void dispatch({ kind: "nav.openProjectOverview", section: "threads" });
  };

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
        onSelectProject={selectProject}
        onCreateThread={createThread}
        onOpenOverview={openTasksOverview}
      />
      {expanded && threads.length > 0 && (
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
