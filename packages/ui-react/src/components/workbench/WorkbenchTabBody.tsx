import { LinkedFiles } from "./LinkedFiles";
import type { ReactNode } from "react";
import { type WorkspaceTabDescriptor, detachedTabId, WORKSPACE_NEW_TAB_KIND } from "@solir/stave";
import { useI18n } from "../../i18n";
import { NativeComponentSlot } from "../../primitives/NativeComponentRegistry";
import { useSlice } from "../../primitives/StaveContext";
import { PluginPanelCard } from "../a2ui/PluginPanelCard";
import {
  collectActivePanels,
  panelTarget,
  PluginSlotPanels,
} from "../a2ui/MarketPluginPanelRenderer";
import { BackgroundProcesses } from "./BackgroundProcesses";
import { PullRequestTab } from "./review/PullRequestTab";
import { AppResourceTab } from "../AppResource";
import { ResourceTab } from "../conversation/ConversationResources";
import { ToolBoundary } from "./ToolBoundary";
import { EmbeddedBrowserSlotView } from "./browser/EmbeddedBrowserSlotView";
import { TurnFileView } from "./TurnFileView";
import { SideChatPanel } from "../conversation/SideChatPanel";
import { TerminalTabView } from "./TerminalTabView";
import { WorkbenchNewTabView } from "./WorkbenchNewTabView";
import {
  WorkbenchApprovalsTab,
  WorkbenchDiffTab,
  WorkbenchFilesTab,
  WorkbenchP2PTab,
  WorkbenchMcpTab,
  WorkbenchThreadsTab,
} from "./WorkbenchTabs";

interface TabBodyRenderArgs {
  readonly tab: WorkspaceTabDescriptor;
}

function PluginTab({ tab }: TabBodyRenderArgs) {
  const { t } = useI18n();
  const plugins = useSlice((s) => s.plugins);
  const entry = collectActivePanels(plugins, "workbench_tab").find(
    (panel) => panelTarget(panel) === tab.targetId
  );
  if (!entry)
    return (
      <output className="m-auto text-sm text-muted-foreground">
        {t("workbench.pluginUnavailable")}
      </output>
    );
  return (
    <div className="solir-thin-scroll overflow-y-auto">
      <PluginPanelCard
        pluginId={entry.pluginId}
        pluginName={entry.pluginName}
        panel={entry.panel}
        projectId={tab.projectId}
      />
    </div>
  );
}

const TAB_BODY_RENDERERS: Readonly<Record<string, (args: TabBodyRenderArgs) => ReactNode>> = {
  [WORKSPACE_NEW_TAB_KIND]: ({ tab }) => <WorkbenchNewTabView tab={tab} />,
  processes: () => <BackgroundProcesses />,
  "pull-request": () => <PullRequestTab />,
  sources: () => <ResourceTab group="sources" />,
  outputs: () => <ResourceTab group="outputs" />,
  plugin: ({ tab }) => <PluginTab tab={tab} />,
  diff: ({ tab }) => <WorkbenchDiffTab focusPath={tab.targetId} />,
  files: ({ tab }) => {
    if (tab.turn) return <TurnFileView tab={tab} turn={tab.turn} />;
    return <WorkbenchFilesTab />;
  },
  tasks: () => <WorkbenchApprovalsTab />,
  p2p: () => <WorkbenchP2PTab />,
  threads: () => <WorkbenchThreadsTab />,
  "source-tree": ({ tab }) => <LinkedFiles key={tab.id} tab={tab} />,
  "app-resource": ({ tab }) => <AppResourceTab tab={tab} />,
  mcp: () => <WorkbenchMcpTab />,
  sidechat: ({ tab }) => <SideChatPanel tab={tab} />,
  terminal: () => <TerminalTabView />,
  browser: () => (
    <NativeComponentSlot
      id="solir.browser"
      mode="inline"
      className="min-h-0 flex-1"
      fallback={<EmbeddedBrowserSlotView NewTab={WorkbenchNewTabView} />}
    />
  ),
};

function renderPrimaryTabBody(props: TabBodyRenderArgs): ReactNode {
  const render = TAB_BODY_RENDERERS[props.tab.kind];
  if (render) return render(props);
  return <WorkbenchNewTabView tab={props.tab} />;
}

export function WorkbenchTabBody(props: TabBodyRenderArgs): ReactNode {
  const { t } = useI18n();
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const detached = useSlice((s) =>
    s.detachedTabIds.includes(detachedTabId(s.activeSessionId, props.tab.id))
  );
  if (detached)
    return (
      <output className="m-auto text-sm text-muted-foreground">
        {t("workbench.detachedBadge")}
      </output>
    );
  const projectId = props.tab.projectId ?? activeProjectId;
  let padding = "p-2.5";
  if (["browser", "diff", "files", "terminal", WORKSPACE_NEW_TAB_KIND].includes(props.tab.kind))
    padding = "p-0";
  return (
    <div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${padding}`}>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <ToolBoundary key={props.tab.id} file={props.tab.kind === "files"}>
          {renderPrimaryTabBody(props)}
        </ToolBoundary>
      </div>
      {props.tab.kind !== WORKSPACE_NEW_TAB_KIND && props.tab.kind !== "plugin" && (
        <PluginSlotPanels slot="workbench_tab" projectId={projectId} />
      )}
    </div>
  );
}
