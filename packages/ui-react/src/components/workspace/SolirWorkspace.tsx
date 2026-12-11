import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { PrimaryTab } from "@solir/stave";
import { useI18n } from "../../i18n";
import { attachAdeShortcuts } from "../../lib/adeShortcuts";
import { NativeComponentSlot } from "../../primitives/NativeComponentRegistry";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { ApprovalSecurityDialog } from "../dialogs/ApprovalSecurityDialog";
import { NewProjectDialog } from "../dialogs/NewProjectDialog";
import { SpotlightCommandDialog } from "../dialogs/SpotlightCommandDialog";
import { SettingsPage } from "../settings/SettingsPage";
import { SidebarContent } from "../SidebarContent";
import { TopGlassBar } from "../TopGlassBar";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { TooltipProvider } from "../ui/tooltip";
import { SideChatPanel } from "../workbench/SideChatPanel";
import { FullModeWorkbench, WorkbenchPanel } from "../workbench/WorkbenchPanel";
import {
  AutomationSubView,
  ChatMainCanvas,
  EmployeesSubView,
  MarketSubView,
} from "./WorkspaceSubViews";

function ChatOrFullMainView() {
  const layoutMode = useSlice((s) => s.workspaceLayoutMode);
  if (layoutMode === "full") {
    return <FullModeWorkbench homeChatSlot={<ChatMainCanvas />} />;
  }
  return <ChatMainCanvas />;
}

const PRIMARY_VIEW_RENDERERS: Record<PrimaryTab, () => ReactNode> = {
  chat: () => <ChatOrFullMainView />,
  employees: () => <EmployeesSubView />,
  automation: () => <AutomationSubView />,
  market: () => <MarketSubView />,
  settings: () => <SettingsPage />,
};

function togglePaneKind(sideChatOpen: boolean): "ui.toggleSideChat" | "ui.toggleWorkbench" {
  if (sideChatOpen) return "ui.toggleSideChat";
  return "ui.toggleWorkbench";
}

function renderRightPaneBody(sideChatOpen: boolean, closePane: () => void): ReactNode {
  if (sideChatOpen) return <SideChatPanel onClose={closePane} />;
  return <WorkbenchPanel onClose={closePane} />;
}

function RightWorkbenchRegion() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeTab = useSlice((s) => s.activeTab);
  const workbenchOpen = useSlice((s) => s.workbenchOpen);
  const sideChatOpen = useSlice((s) => s.sideChatOpen);
  const layoutMode = useSlice((s) => s.workspaceLayoutMode);
  const viewportClass = useSlice((s) => s.capabilities.viewportClass);

  const showSplitWorkbench = layoutMode === "split" && workbenchOpen;
  const showStandaloneSideChat = sideChatOpen && !showSplitWorkbench;
  const isOpen = activeTab === "chat" && (showSplitWorkbench || showStandaloneSideChat);
  if (!isOpen) return null;

  const closePane = () => {
    void dispatch({ kind: togglePaneKind(showStandaloneSideChat) });
  };

  const body = renderRightPaneBody(showStandaloneSideChat, closePane);
  let titleText = t("nav.workbench");
  if (showStandaloneSideChat) titleText = t("nav.sideChat");

  if (viewportClass === "wide") {
    return (
      <aside className="solir-rail-surface hidden mt-2.5 mr-2.5 mb-2.5 h-[calc(100%-20px)] w-[50%] min-w-[420px] max-w-[640px] shrink-0 overflow-hidden rounded-[20px] border border-border/80 bg-card/85 shadow-sm lg:block">
        <div className="h-full overflow-hidden">{body}</div>
      </aside>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) closePane();
      }}
    >
      <DialogContent
        showClose={false}
        className="left-auto right-0 top-0 h-dvh w-[min(100vw,28rem)] max-w-full translate-x-0 translate-y-0 overflow-hidden rounded-none p-0 sm:rounded-l-2xl"
      >
        <DialogTitle className="sr-only">{titleText}</DialogTitle>
        {body}
      </DialogContent>
    </Dialog>
  );
}

function sidebarWidthClass(reviewRailOpen: boolean): string {
  if (reviewRailOpen) return "w-[312px]";
  return "w-[264px]";
}

export function SolirWorkspace() {
  const dispatch = useDispatch();
  const graph = useStaveGraph();
  const { t } = useTranslation(["web", "native"]);
  const activeTab = useSlice((s) => s.activeTab);
  const sidebarOpenDesktop = useSlice((s) => s.sidebarOpenDesktop);
  const reviewRailOpen = useSlice((s) => s.reviewRailOpen);
  const mobileDrawerOpen = useSlice((s) => s.mobileDrawerOpen);
  const toastMessage = useSlice((s) => s.toastMessage);
  const layoutMode = useSlice((s) => s.workspaceLayoutMode);

  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const activeWorkspaceTabId = useSlice((s) => s.activeWorkspaceTabId);
  const isFullWorkbenchActive =
    activeTab === "chat" &&
    layoutMode === "full" &&
    workspaceTabs.some((tab) => tab.id === activeWorkspaceTabId);

  const attachRootShortcuts = (el: HTMLDivElement | null) => {
    if (!el) return;
    return attachAdeShortcuts(dispatch, graph.getState);
  };

  let desktopSidebarNode: ReactNode = null;
  if (sidebarOpenDesktop) {
    desktopSidebarNode = (
      <aside
        className={`solir-rail-surface hidden h-full shrink-0 border-r border-border transition-[width] duration-200 lg:block ${sidebarWidthClass(reviewRailOpen)}`}
      >
        <div className="h-full overflow-hidden">
          <SidebarContent />
        </div>
      </aside>
    );
  }

  return (
    <TooltipProvider delayDuration={250}>
      <div
        ref={attachRootShortcuts}
        data-layout-mode={layoutMode}
        className="solir-canvas-solid solir-ambient-backdrop flex h-dvh w-full overflow-hidden text-foreground"
      >
        <NativeComponentSlot id="solir.sidebar" mode="region" fallback={desktopSidebarNode} />

        <Dialog
          open={mobileDrawerOpen}
          onOpenChange={(open) => void dispatch({ kind: "ui.setMobileDrawer", open })}
        >
          <DialogContent
            showClose
            className="left-0 top-0 h-dvh w-[284px] max-w-[85vw] translate-x-0 translate-y-0 overflow-hidden rounded-none rounded-r-2xl p-0"
          >
            <DialogTitle className="sr-only">{t("native:sidebar.navTitle")}</DialogTitle>
            <SidebarContent inMobileSheet />
          </DialogContent>
        </Dialog>

        {isFullWorkbenchActive && (
          <div className="mt-2.5 mr-2.5 mb-2.5 flex h-[calc(100%-20px)] min-w-0 flex-1 flex-col overflow-hidden rounded-[20px] border border-border/80 bg-card/85 shadow-sm">
            <FullModeWorkbench homeChatSlot={<ChatMainCanvas />} />
          </div>
        )}

        {!isFullWorkbenchActive && (
          <main className="solir-main-safe-canvas relative flex min-w-0 flex-1 flex-col overflow-hidden">
            <NativeComponentSlot id="solir.toolbar" mode="region" fallback={<TopGlassBar />} />
            {PRIMARY_VIEW_RENDERERS[activeTab]()}
            {toastMessage && (
              <output
                aria-live="polite"
                style={{ top: "calc(var(--solir-safe-top, 60px) + 10px)" }}
                className="pointer-events-none absolute left-1/2 z-40 -translate-x-1/2"
              >
                <div className="solir-glass-surface rounded-full px-3.5 py-1.5 text-xs font-medium text-foreground">
                  {toastMessage}
                </div>
              </output>
            )}
          </main>
        )}

        <NativeComponentSlot
          id="solir.inspector"
          mode="region"
          fallback={<RightWorkbenchRegion />}
        />
        <NativeComponentSlot
          id="solir.security-modal"
          mode="region"
          fallback={<ApprovalSecurityDialog />}
        />
        <SpotlightCommandDialog />
        <NewProjectDialog />
      </div>
    </TooltipProvider>
  );
}
