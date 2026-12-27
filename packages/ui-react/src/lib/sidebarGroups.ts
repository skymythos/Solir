import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import {
  type WorkspaceTabDescriptor,
  panelKeyForSession,
  type StaveState,
  type SidebarEnvFilter,
} from "@solir/stave";

export interface SidebarProjectGroup {
  readonly project: WorkspaceProject;
  readonly sessions: readonly SessionSummary[];
}

export interface FavoriteTab {
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly viewKey: string;
  readonly id: string;
  readonly title: string;
}

interface Options {
  readonly titleFor?: (tab: WorkspaceTabDescriptor) => string;
  readonly panels?: Pick<StaveState, "sessionViewKey" | "workspaceTabs" | "backgroundViews">;
  readonly projects: readonly WorkspaceProject[];
  readonly sessions: readonly SessionSummary[];
  readonly query: string;
  readonly env: SidebarEnvFilter;
  readonly clusterId?: string;
}

export function matchesSession(session: SessionSummary, query: string) {
  if (!query) return true;
  return [session.title, session.cli, session.branch].some((text) =>
    text?.toLowerCase().includes(query)
  );
}

function visible(item: SessionSummary | WorkspaceProject, options: Options) {
  if (item.archived || ("sideChat" in item && item.sideChat)) return false;
  if (item.executionEnv === "remote")
    return options.env !== "local" && item.clusterId === options.clusterId;
  return options.env !== "remote";
}

function byRecency(a: SessionSummary, b: SessionSummary) {
  return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
}

export function matchesProject(project: WorkspaceProject, query: string) {
  return [project.name, project.dir].some((value) => value.toLowerCase().includes(query));
}

function buildProjectGroups(options: Options, byProject: Map<string, SessionSummary[]>) {
  const local: SidebarProjectGroup[] = [];
  const remote: SidebarProjectGroup[] = [];
  for (const project of options.projects) {
    if (!visible(project, options)) continue;
    const sessions = byProject.get(project.id) ?? [];
    const match = matchesProject(project, options.query);
    let filtered = sessions;
    if (!match) filtered = sessions.filter((s) => matchesSession(s, options.query));
    if (!match && !filtered.length) continue;
    if (project.executionEnv === "remote") remote.push({ project, sessions: filtered });
    else local.push({ project, sessions });
  }
  return { local, remote };
}

function favoritesForSession(
  options: Options,
  session: SessionSummary,
  projects: Map<string, WorkspaceProject>
) {
  const { panels, query } = options;
  if (!panels) return [];
  const viewKey = panelKeyForSession(session, projects);
  if (!viewKey) return [];
  let view: Pick<StaveState, "workspaceTabs"> | undefined = panels;
  if (viewKey !== panels.sessionViewKey) view = panels.backgroundViews.get(viewKey);
  if (!view) return [];
  return view.workspaceTabs
    .filter((tab) => tab.pinned && !tab.isPreview)
    .map((tab) => ({
      id: tab.id,
      title: options.titleFor?.(tab) ?? tab.title,
      sessionId: session.id,
      sessionTitle: session.title,
      viewKey,
    }))
    .filter((item) => item.title.toLowerCase().includes(query));
}

function sessionVisible(
  session: SessionSummary,
  options: Options,
  projects: ReadonlyMap<string, WorkspaceProject>
) {
  if (!visible(session, options)) return false;
  const project = projects.get(session.projectId ?? "");
  return !project || visible(project, options);
}

export function groupSidebar(options: Options) {
  const favorites: FavoriteTab[] = [];
  const projects = new Map(options.projects.map((p) => [p.id, p]));
  const pinned: SessionSummary[] = [];
  const recent: SessionSummary[] = [];
  const remoteChats: SessionSummary[] = [];
  const byProject = new Map<string, SessionSummary[]>();
  for (const session of options.sessions) {
    if (!sessionVisible(session, options, projects)) continue;
    favorites.push(...favoritesForSession(options, session, projects));
    const match = matchesSession(session, options.query);
    if (session.pinned && match) pinned.push(session);
    if (session.projectId) {
      const group = byProject.get(session.projectId) ?? [];
      group.push(session);
      byProject.set(session.projectId, group);
      continue;
    }
    if (!match) continue;
    if (session.executionEnv === "remote") remoteChats.push(session);
    else if (!session.pinned) recent.push(session);
  }
  const { local, remote } = buildProjectGroups(options, byProject);
  return {
    favorites: favorites.toSorted((a, b) => a.sessionId.localeCompare(b.sessionId)),
    pinned: pinned.toSorted(byId),
    recent: recent.toSorted(byRecency),
    local,
    remote,
    remoteChats: remoteChats.toSorted(byRecency),
  };
}

function byId(a: SessionSummary, b: SessionSummary) {
  return a.id.localeCompare(b.id);
}

export function heldOrder(
  threads: readonly SessionSummary[],
  rows: readonly SessionSummary[],
  held: readonly string[] | null
) {
  if (!held) return rows;
  const current = new Map(threads.map((thread) => [thread.id, thread]));
  const stable: SessionSummary[] = [];
  for (const id of held) {
    const thread = current.get(id);
    if (thread) stable.push(thread);
    current.delete(id);
  }
  return stable.concat(rows.filter((thread) => current.has(thread.id)));
}
