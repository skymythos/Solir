import type { ReactNode } from "react";
import type { WorkspaceTabDescriptor } from "@solir/protocol";
import { WORKSPACE_NEW_TAB_KIND } from "@solir/stave";
import { EmbeddedBrowserSlotView } from "./EmbeddedBrowserSlotView";
import { SideChatPanel } from "./SideChatPanel";
import { TerminalTabView } from "./TerminalTabView";
import { WorkbenchNewTabView } from "./WorkbenchNewTabView";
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

export function WorkbenchTabBody(props: TabBodyRenderArgs): ReactNode {
  const render = TAB_BODY_RENDERERS[props.tab.kind];
  if (render) return render(props);
  return <WorkbenchNewTabView tab={props.tab} />;
}
