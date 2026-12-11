import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FileCode2, FileDiff, Globe, Radio, ShieldAlert, Terminal, X } from "lucide-react";
import type { WorkspaceTabDescriptor } from "@solir/protocol";
import { parseWorkbenchTab, WORKSPACE_CHAT_HOME_TAB_ID, type WorkbenchTab } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Separator } from "../ui/primitives";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { EmbeddedBrowserSlotView } from "./EmbeddedBrowserSlotView";
import { FullModeCompactComposer } from "./FullModeCompactComposer";
import { SideChatPanel } from "./SideChatPanel";
import { TerminalTabView } from "./TerminalTabView";
import {
  WorkbenchApprovalsTab,
  WorkbenchDiffTab,
  WorkbenchFilesTab,
  WorkbenchP2PTab,
  WorkbenchThreadsTab,
} from "./WorkbenchTabs";
import { WorkspaceTabStrip } from "./WorkspaceTabStrip";

function resolveVisibleWorkbenchTab(
  tab: WorkbenchTab,
  supportsDesktopSlots: boolean
): WorkbenchTab {
  if (!supportsDesktopSlots && (tab === "terminal" || tab === "browser")) {
    return "diff";
  }
  return tab;
}

function resolveTabGridClass(supportsDesktopSlots: boolean): string {
  if (supportsDesktopSlots) return "grid w-full grid-cols-6";
  return "grid w-full grid-cols-4";
}

function resolveDiffFocusPath(tab: WorkspaceTabDescriptor | null): string | undefined {
  if (tab && tab.kind === "diff") return tab.targetId;
  return undefined;
}

function renderDynamicTabBody(
  tab: WorkspaceTabDescriptor,
  supportsDesktopSlots: boolean,
  onCloseSideChat: () => void
): ReactNode {
  const renderers: Readonly<Record<string, () => ReactNode>> = {
    diff: () => <WorkbenchDiffTab focusPath={tab.targetId} />,
    files: () => <WorkbenchFilesTab />,
    tasks: () => <WorkbenchApprovalsTab />,
    p2p: () => <WorkbenchP2PTab />,
    threads: () => <WorkbenchThreadsTab />,
    sidechat: () => <SideChatPanel onClose={onCloseSideChat} />,
    terminal: () => {
      if (supportsDesktopSlots) return <TerminalTabView />;
      return <WorkbenchDiffTab />;
    },
    browser: () => {
      if (supportsDesktopSlots) return <EmbeddedBrowserSlotView />;
      return <WorkbenchDiffTab />;
    },
  };
  const render = renderers[tab.kind];
  if (render) return render();
  return <WorkbenchDiffTab focusPath={tab.targetId} />;
}

export function FullModeWorkbench({ homeChatSlot }: { homeChatSlot: ReactNode }) {
  const dispatch = useDispatch();
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const activeWorkspaceTabId = useSlice((s) => s.activeWorkspaceTabId);
  const supportsDesktopSlots = useSlice((s) => s.capabilities.supportsLocalPty);

  const activeTab = workspaceTabs.find((tab) => tab.id === activeWorkspaceTabId) ?? null;
  const isHomeChat =
    !activeTab || !activeWorkspaceTabId || activeWorkspaceTabId === WORKSPACE_CHAT_HOME_TAB_ID;

  return (
    <div
      data-testid="solir-full-workbench"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <WorkspaceTabStrip showHomeChatTab />
      {isHomeChat && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{homeChatSlot}</div>
      )}
      {!isHomeChat && activeTab && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-hidden p-3">
            {renderDynamicTabBody(activeTab, supportsDesktopSlots, () => {
              void dispatch({ kind: "workspaceTab.close", tabId: activeTab.id });
            })}
          </div>
          <FullModeCompactComposer />
        </div>
      )}
    </div>
  );
}

function WorkbenchSplitTabsHeader({ supportsDesktopSlots }: { supportsDesktopSlots: boolean }) {
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  return (
    <TabsList className={resolveTabGridClass(supportsDesktopSlots)}>
      <TabsTrigger value="diff">
        <FileDiff className="size-3" />
        <span>{tNat("native:workbench.tabDiff")}</span>
      </TabsTrigger>
      <TabsTrigger value="files">
        <FileCode2 className="size-3" />
        <span>{tNat("native:workbench.tabFiles")}</span>
      </TabsTrigger>
      <TabsTrigger value="tasks">
        <ShieldAlert className="size-3" />
        <span>{tNat("native:workbench.tabApprovals")}</span>
      </TabsTrigger>
      <TabsTrigger value="p2p">
        <Radio className="size-3" />
        <span>{tNat("native:workbench.tabP2p")}</span>
      </TabsTrigger>
      {supportsDesktopSlots && (
        <TabsTrigger value="terminal">
          <Terminal className="size-3" />
          <span>{t("workbench.terminal")}</span>
        </TabsTrigger>
      )}
      {supportsDesktopSlots && (
        <TabsTrigger value="browser">
          <Globe className="size-3" />
          <span>{t("workbench.browser")}</span>
        </TabsTrigger>
      )}
    </TabsList>
  );
}

export function WorkbenchPanel({ onClose }: { onClose: () => void }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const workbenchTab = useSlice((s) => s.workbenchTab);
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const activeWorkspaceTabId = useSlice((s) => s.activeWorkspaceTabId);
  const supportsDesktopSlots = useSlice((s) => s.capabilities.supportsLocalPty);
  const activeValue = resolveVisibleWorkbenchTab(workbenchTab, supportsDesktopSlots);
  const activeCustomTab = workspaceTabs.find((tab) => tab.id === activeWorkspaceTabId) ?? null;

  const handleTabChange = (value: string) => {
    const parsed = parseWorkbenchTab(value);
    if (!parsed) return;
    if (!supportsDesktopSlots && (parsed === "terminal" || parsed === "browser")) {
      return;
    }
    void dispatch({ kind: "ui.setWorkbenchTab", tab: parsed });
  };

  const handleCloseSideChatTab = () => {
    if (activeCustomTab && activeCustomTab.kind === "sidechat") {
      void dispatch({ kind: "workspaceTab.close", tabId: activeCustomTab.id });
      return;
    }
    void dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
  };

  return (
    <div className="flex h-full w-full min-w-0 flex-col overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <span className="font-sans text-sm font-semibold text-foreground">
            {t("workbench.title")}
          </span>
          <Badge variant="outline">{t("workbench.local")}</Badge>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={tNat("native:workbench.closeAria")}
          onClick={onClose}
        >
          <X className="size-3.5" />
        </Button>
      </div>

      <Separator />

      {workspaceTabs.length > 0 && <WorkspaceTabStrip showHomeChatTab={false} />}

      <Tabs
        value={activeValue}
        onValueChange={handleTabChange}
        className="flex min-h-0 flex-1 flex-col overflow-hidden p-3"
      >
        <WorkbenchSplitTabsHeader supportsDesktopSlots={supportsDesktopSlots} />

        <TabsContent value="diff" className="min-h-0 flex-1 overflow-hidden">
          <WorkbenchDiffTab focusPath={resolveDiffFocusPath(activeCustomTab)} />
        </TabsContent>
        <TabsContent value="files" className="min-h-0 flex-1 overflow-hidden">
          <WorkbenchFilesTab />
        </TabsContent>
        <TabsContent value="tasks" className="min-h-0 flex-1 overflow-hidden">
          <WorkbenchApprovalsTab />
        </TabsContent>
        <TabsContent value="p2p" className="min-h-0 flex-1 overflow-hidden">
          <WorkbenchP2PTab />
        </TabsContent>
        {supportsDesktopSlots && (
          <TabsContent value="terminal" className="min-h-0 flex-1 overflow-hidden">
            <TerminalTabView />
          </TabsContent>
        )}
        {supportsDesktopSlots && (
          <TabsContent value="browser" className="min-h-0 flex-1 overflow-hidden">
            <EmbeddedBrowserSlotView />
          </TabsContent>
        )}
        <TabsContent value="threads" className="min-h-0 flex-1 overflow-hidden">
          <WorkbenchThreadsTab />
        </TabsContent>
        <TabsContent value="sidechat" className="min-h-0 flex-1 overflow-hidden">
          <SideChatPanel onClose={handleCloseSideChatTab} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
