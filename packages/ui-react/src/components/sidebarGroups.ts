import { useMemo, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import {
  type WorkspaceTabDescriptor,
  activeConnectorCluster,
  panelKeyForSession,
  type StaveState,
  type SidebarEnvFilter,
} from "@solir/stave";
import { resolveTabLabel } from "./workbench/WorkspaceTabPill";
import { useSlice } from "../primitives/StaveContext";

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
  if (item.archived) return false;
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

export function useSidebarGroups() {
  const { t } = useTranslation("web");
  const browserTabs = useSlice((s) => s.browserTabs);
  const sessions = useSlice((s) => s.sessions);
  const projects = useSlice((s) => s.projects);
  const env = useSlice((s) => s.sidebarEnvFilter);
  const clusterId = useSlice((s) => activeConnectorCluster(s)?.clusterId);
  const query = useSlice((s) => s.searchQuery.trim().toLowerCase());
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const sessionViewKey = useSlice((s) => s.sessionViewKey);
  const backgroundViews = useSlice((s) => s.backgroundViews);
  const groups = useMemo(
    () =>
      groupSidebar({
        sessions,
        projects,
        env,
        clusterId,
        query,
        panels: { workspaceTabs, sessionViewKey, backgroundViews },
        titleFor: (tab) => {
          const browser = browserTabs.find((item) => item.tabId === tab.targetId);
          return resolveTabLabel(tab, browser?.title, (key) => t(key));
        },
      }),
    [
      sessions,
      projects,
      env,
      clusterId,
      query,
      workspaceTabs,
      sessionViewKey,
      backgroundViews,
      browserTabs,
      t,
    ]
  );
  return { groups, env, clusterId, query };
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
    else recent.push(session);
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

export function byId(a: SessionSummary, b: SessionSummary) {
  return a.id.localeCompare(b.id);
}

export function moveSidebarFocus(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if (!(event.target instanceof HTMLButtonElement) || !event.target.dataset.sidebarRow) return;
  const tree = event.currentTarget.closest("[data-sidebar-tree]");
  if (!tree) return;
  const rows = Array.from(tree.querySelectorAll<HTMLButtonElement>("button[data-sidebar-row]"));
  let step = 1;
  if (event.key === "ArrowUp") step = -1;
  const next = rows[rows.indexOf(event.target) + step];
  if (!next) return;
  event.preventDefault();
  next.focus({ preventScroll: true });
  next.scrollIntoView?.({ block: "nearest" });
}
