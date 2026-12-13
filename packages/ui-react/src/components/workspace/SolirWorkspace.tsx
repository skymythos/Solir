import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { PrimaryTab } from "@solir/stave";
import { useI18n } from "../../i18n";
import { attachAdeShortcuts } from "../../lib/adeShortcuts";
import { attachNativeGlassRegion } from "../../lib/macosGlassRegions";
import { NativeComponentSlot } from "../../primitives/NativeComponentRegistry";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { ApprovalSecurityDialog } from "../dialogs/ApprovalSecurityDialog";
import { AutomationEditorDialog } from "../dialogs/AutomationEditorDialog";
import { EmployeeEditorDialog } from "../dialogs/EmployeeEditorDialog";
import { NewProjectDialog } from "../dialogs/NewProjectDialog";
import { QuickPairConnectorDialog } from "../QuickPairConnectorDialog";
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
      <aside className="hidden h-full w-[50%] min-w-[420px] max-w-[680px] shrink-0 overflow-hidden border-l border-border bg-card lg:block">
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
  return "w-[244px]";
}

const TOAST_TOP_STYLE = {
  top: "calc(max(var(--solir-safe-top, 0px), var(--solir-project-tabbar-height, 44px)) + 10px)",
} as const;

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
      <div className="hidden h-full shrink-0 py-2.5 pr-1.5 pl-2.5 lg:block">
        <aside
          ref={(el) => attachNativeGlassRegion(el, "sidebar", 20)}
          data-testid="solir-floating-sidebar"
          className={`solir-floating-glass-sidebar h-full overflow-hidden rounded-[20px] transition-[width] duration-200 ${sidebarWidthClass(reviewRailOpen)}`}
        >
          <SidebarContent />
        </aside>
      </div>
    );
  }

  return (
    <TooltipProvider delayDuration={250}>
      <div
        ref={attachRootShortcuts}
        data-layout-mode={layoutMode}
        className="solir-workspace-shell solir-ambient-backdrop flex h-dvh w-full overflow-hidden text-foreground"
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
          <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-card">
            <FullModeWorkbench homeChatSlot={<ChatMainCanvas />} />
          </div>
        )}

        {!isFullWorkbenchActive && (
          <main className="solir-main-safe-canvas relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
            <NativeComponentSlot id="solir.toolbar" mode="region" fallback={<TopGlassBar />} />
            {PRIMARY_VIEW_RENDERERS[activeTab]()}
            {toastMessage && (
              <output
                aria-live="polite"
                style={TOAST_TOP_STYLE}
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
        <QuickPairConnectorDialog />
        <EmployeeEditorDialog />
        <AutomationEditorDialog />
      </div>
    </TooltipProvider>
  );
}
