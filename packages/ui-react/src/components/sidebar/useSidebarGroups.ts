import { useMemo, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { activeConnectorCluster } from "@solir/stave";
import { useSlice } from "../../primitives/StaveContext";
import { resolveTabLabel } from "../../lib/workbenchTools";
import { groupSidebar } from "../../lib/sidebarGroups";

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
