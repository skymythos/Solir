import type { ReactNode } from "react";
import type { WorkspaceTabDescriptor } from "@solir/protocol";
import { WORKSPACE_NEW_TAB_KIND } from "@solir/stave";
import { useSlice } from "../../primitives/StaveContext";
import { PluginSlotPanels } from "../workspace/MarketPluginPanelRenderer";
import { EmbeddedBrowserSlotView } from "./EmbeddedBrowserSlotView";
import { SideChatPanel } from "./SideChatPanel";
import { TerminalTabView } from "./TerminalTabView";
import { WorkbenchNewTabView } from "./WorkbenchNewTabView";
import { WorkbenchUtilityStrip } from "./WorkbenchUtilityStrip";
import {
  WorkbenchApprovalsTab,
  WorkbenchDiffTab,
  WorkbenchFilesTab,
  WorkbenchP2PTab,
  WorkbenchThreadsTab,
} from "./WorkbenchTabs";

interface TabBodyRenderArgs {
  readonly tab: WorkspaceTabDescriptor;
  readonly supportsDesktopSlots: boolean;
  readonly onCloseSideChat: () => void;
}

const TAB_BODY_RENDERERS: Readonly<Record<string, (args: TabBodyRenderArgs) => ReactNode>> = {
  [WORKSPACE_NEW_TAB_KIND]: ({ tab }) => <WorkbenchNewTabView tab={tab} />,
  diff: ({ tab }) => <WorkbenchDiffTab focusPath={tab.targetId} />,
  files: () => <WorkbenchFilesTab />,
  tasks: () => <WorkbenchApprovalsTab />,
  p2p: () => <WorkbenchP2PTab />,
  threads: () => <WorkbenchThreadsTab />,
  sidechat: ({ onCloseSideChat }) => <SideChatPanel onClose={onCloseSideChat} />,
  terminal: ({ supportsDesktopSlots }) => {
    if (supportsDesktopSlots) return <TerminalTabView />;
    return <WorkbenchDiffTab />;
  },
  browser: ({ supportsDesktopSlots }) => {
    if (supportsDesktopSlots) return <EmbeddedBrowserSlotView />;
    return <WorkbenchDiffTab />;
  },
};

function renderPrimaryTabBody(props: TabBodyRenderArgs): ReactNode {
  const render = TAB_BODY_RENDERERS[props.tab.kind];
  if (render) return render(props);
  return <WorkbenchNewTabView tab={props.tab} />;
}

export function WorkbenchTabBody(props: TabBodyRenderArgs): ReactNode {
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const projectId = props.tab.projectId ?? activeProjectId;
  return (
    <>
      <WorkbenchUtilityStrip tabKind={props.tab.kind} />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {renderPrimaryTabBody(props)}
      </div>
      <PluginSlotPanels slot="workbench_tab" projectId={projectId} />
    </>
  );
}
