import { useRef, useState } from "react";
import { useSideChatLabels } from "../conversation/sideChatLabels";
import { useTranslation } from "react-i18next";
import {
  activeWorkspaceDir,
  type BrowserPartitionMode,
  type WorkspaceTabDescriptor,
} from "@solir/stave";
import { Puzzle } from "lucide-react";
import { collectActivePanels, panelTarget } from "../a2ui/MarketPluginPanelRenderer";
import { useI18n } from "../../i18n";
import { useNativeComponentRegistered } from "../../primitives/NativeComponentRegistry";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { RecentOutputs } from "../conversation/SummaryActivity";
import { NewTabLaunchSection } from "./NewTabLauncherParts";
import { NewTabSearch, SuggestedFiles } from "./NewTabSearch";
import {
  resolveFileTabTitle,
  type LaunchTarget,
  type LauncherContext,
} from "../../lib/newTabHelpers";
import { existingToolTab, workbenchTools, type WorkbenchTool } from "../../lib/workbenchTools";

function useLauncherContext(nativeBrowser: boolean, tab: WorkspaceTabDescriptor): LauncherContext {
  const { t, locale } = useI18n();
  const browser = useSlice((s) => s.browserAvailable) || nativeBrowser;
  const tabs = useSlice((s) => s.workspaceTabs);
  const { t: native } = useTranslation(["web", "native"]);
  return {
    sideChatLabels: useSideChatLabels(),
    nativeTitles: new Map([
      ["diff", native("native:workbench.tabDiff")],
      ["files", native("native:workbench.tabFiles")],
      ["tasks", native("native:workbench.tabApprovals")],
      ["p2p", native("native:workbench.tabP2p")],
    ]),
    t,
    tabs: tabs.filter((entry) => entry.id !== tab.id),
    browsers: useSlice((s) => s.browserTabs),
    browser,
    locale,
    tools: useLauncherTools(t, browser && tab.kind !== "browser"),
    files: useSlice((s) => s.files),
    closed: useSlice((s) => s.closedTabUndoStack),
    diffs: useSlice((s) => s.diffs),
    blocks: useSlice((s) => s.blockDescriptorsBySession[s.activeSessionId]),
    dir: useSlice(activeWorkspaceDir),
  };
}

function useLauncherTools(t: LauncherContext["t"], browser: boolean) {
  const supportsPty = useSlice((s) => s.ptyAvailable);
  const plugins = useSlice((s) => s.plugins);
  return workbenchTools(
    t,
    browser,
    supportsPty,
    collectActivePanels(plugins, "workbench_tab").map((entry) => ({
      kind: "plugin",
      id: panelTarget(entry),
      label: entry.panel.title || entry.pluginName,
      icon: Puzzle,
      installedAt: entry.installedAt,
    }))
  );
}

function useIsolatedWorktree() {
  return useSlice((s) =>
    Boolean(
      s.activeProjectId &&
      s.sessions.some(
        (session) =>
          session.id === s.activeSessionId &&
          session.projectId === s.activeProjectId &&
          session.worktreePath &&
          !session.archived
      )
    )
  );
}

export function WorkbenchNewTabView({ tab }: { tab: WorkspaceTabDescriptor }) {
  const dispatch = useDispatch();
  const graph = useStaveGraph();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const nativeBrowser = useNativeComponentRegistered("solir.browser");
  const context = useLauncherContext(nativeBrowser, tab);
  const [mode, setMode] = useState<BrowserPartitionMode>("sandbox_preview");
  const opening = useRef(false);
  const browserLauncher = tab.kind === "browser";
  let profile;
  if (browserLauncher) profile = { mode, onChange: setMode };
  const isolated = useIsolatedWorktree();
  const current = () => {
    const state = graph.getState();
    return (
      !opening.current &&
      state.activeTab === "chat" &&
      state.workbenchOpen &&
      state.sessionViewKey === viewKey &&
      state.activeWorkspaceTabId === tab.id &&
      state.workspaceTabs.includes(tab)
    );
  };
  const select = (tabId: string) =>
    void dispatch({ kind: "workspaceTab.select", tabId, replaceTabId: tab.id });
  const replace = (kind: string, title: string, targetId?: string, initialUrl?: string) => {
    void dispatch({
      kind: "workspaceTab.upsert",
      activate: true,
      tab: {
        ...tab,
        kind,
        title,
        targetId,
        initialUrl,
        projectId: graph.getState().activeProjectId ?? tab.projectId,
        isPreview: false,
      },
    });
  };
  const openTool = (tool: WorkbenchTool) => {
    if (!current()) return;
    void dispatch({ kind: "workspace.recordShortcut", id: tool.id });
    const { kind } = tool;
    if (kind === "sidechat") return void dispatch({ kind: "sidechat.open", replaceTabId: tab.id });
    if (kind === "terminal" || kind === "browser") {
      replace(kind, kind);
      if (kind === "terminal" && isolated)
        void dispatch({ kind: "pty.spawn", profile: "sandboxed" });
      return;
    }
    const existing = existingToolTab(tool, context.tabs);
    if (existing) return select(existing.id);
    if (kind === "plugin") return replace(kind, tool.label, tool.id);
    replace(kind, kind);
  };
  const choose = (target: LaunchTarget) => {
    if (!current()) return;
    if (target.kind === "tool") return openTool(target.tool);
    if (target.kind === "tab") return select(target.tabId);
    if (target.kind === "file") {
      const existing = context.tabs.find(
        (t) => t.kind === "files" && !t.turn && t.targetId === target.path
      );
      if (existing) return select(existing.id);
      return replace("files", resolveFileTabTitle(target.path), target.path);
    }
    if (!context.browser) return;
    const url = target.url;
    const title = new URL(url).hostname;
    if (nativeBrowser) return replace("browser", title, undefined, url);
    if (!browserLauncher) replace("browser", title);
    opening.current = true;
    void dispatch({ kind: "browser.openTab", url, mode }).finally(() => {
      opening.current = false;
    });
  };
  return (
    <div
      data-testid="solir-workbench-newtab"
      className="solir-thin-scroll @container-size flex h-full min-h-0 flex-col overflow-x-hidden overflow-y-auto bg-card px-5 select-none"
    >
      <div className="mx-auto flex w-full max-w-xl flex-col gap-8 pt-[max(25cqh,2rem)] pb-8">
        <NewTabSearch context={context} onChoose={choose} profile={profile} />
        <NewTabLaunchSection tools={context.tools} onOpen={openTool} />
        <RecentOutputs />
        <SuggestedFiles context={context} onChoose={choose} />
      </div>
    </div>
  );
}
