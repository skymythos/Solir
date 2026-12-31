import { lazy, Suspense, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import type { PrimaryTab } from "@solir/stave";
import { RightWorkbenchRegion } from "../workbench/RightWorkbenchRegion";
import { attachAdeShortcuts } from "../../lib/adeShortcuts";
import { DesktopSidebar } from "../sidebar/DesktopSidebar";
import { NativeComponentSlot } from "../../primitives/NativeComponentRegistry";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { ApprovalSecurityDialog } from "../dialogs/ApprovalSecurityDialog";
import { AutomationEditorDialog } from "../dialogs/AutomationEditorDialog";
import { EmployeeEditorDialog } from "../dialogs/EmployeeEditorDialog";
import { NewProjectDialog } from "../dialogs/NewProjectDialog";
import { QuickPairConnectorDialog } from "../QuickPairConnectorDialog";
import { SpotlightCommandDialog } from "../dialogs/SpotlightCommandDialog";
import { SidebarContent } from "../sidebar/SidebarContent";
import { TopGlassBar } from "../TopGlassBar";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { TooltipProvider, tooltipDelayMs } from "../ui/tooltip";
import { ProjectStarter } from "../ui/ProjectStarter";
import { SummaryRegion } from "../workspace/SummaryRegion";
import { WorkbenchPanel } from "../workbench/WorkbenchPanel";
import { ChatMainCanvas } from "../workspace/WorkspaceSubViews";

const PRIMARY_VIEWS: Record<PrimaryTab, ComponentType> = {
  chat: ChatMainCanvas,
  employees: lazy(async () => ({
    default: (await import("../workspace/EmployeesSubView")).EmployeesSubView,
  })),
  automation: lazy(async () => ({
    default: (await import("../workspace/AutomationSubView")).AutomationSubView,
  })),
  market: lazy(async () => ({
    default: (await import("../workspace/MarketSubView")).MarketSubView,
  })),
  settings: lazy(async () => ({
    default: (await import("../settings/SettingsPage")).SettingsPage,
  })),
};

const TOAST_TOP_STYLE = {
  top: "calc(max(var(--solir-safe-top, 0px), var(--solir-project-tabbar-height, 44px)) + 10px)",
} as const;

export function SolirWorkspace() {
  const dispatch = useDispatch();
  const graph = useStaveGraph();
  const { t } = useTranslation(["web", "native"]);
  const activeTab = useSlice((s) => s.activeTab);
  const mobileDrawerOpen = useSlice((s) => s.mobileDrawerOpen);
  const toastMessage = useSlice((s) => s.toastMessage);
  const layoutMode = useSlice((s) => s.workspaceLayoutMode);

  const hasSelectedTab = useSlice((s) =>
    s.workspaceTabs.some((tab) => tab.id === s.activeWorkspaceTabId)
  );
  const PrimaryView = PRIMARY_VIEWS[activeTab];
  const toast = toastMessage && (
    <output
      aria-live="polite"
      style={TOAST_TOP_STYLE}
      className="pointer-events-none absolute left-1/2 z-40 -translate-x-1/2"
    >
      <div className="solir-glass-surface rounded-full px-3.5 py-1.5 text-xs font-medium text-foreground">
        {toastMessage}
      </div>
    </output>
  );
  const isFullWorkbenchActive = activeTab === "chat" && layoutMode === "full" && hasSelectedTab;

  const attachRootShortcuts = (el: HTMLDivElement | null) => {
    if (!el) return;
    return attachAdeShortcuts(dispatch, graph.getState);
  };

  return (
    <TooltipProvider delayDuration={tooltipDelayMs}>
      <div
        ref={attachRootShortcuts}
        data-layout-mode={layoutMode}
        className="solir-workspace-shell solir-ambient-backdrop flex h-dvh w-full overflow-hidden text-foreground"
      >
        <NativeComponentSlot id="solir.sidebar" mode="region" fallback={<DesktopSidebar />} />

        <Dialog
          open={mobileDrawerOpen}
          onOpenChange={(open) => void dispatch({ kind: "ui.setMobileDrawer", open })}
        >
          <DialogContent
            showClose
            onEscapeKeyDown={(event) => {
              if (
                event.target instanceof HTMLInputElement &&
                event.target.hasAttribute("data-sidebar-search")
              )
                event.preventDefault();
            }}
            className="left-0 top-0 h-dvh w-[284px] max-w-[85vw] translate-x-0 translate-y-0 overflow-hidden rounded-none rounded-r-2xl p-0"
          >
            <DialogTitle className="sr-only">{t("native:sidebar.navTitle")}</DialogTitle>
            <SidebarContent inMobileSheet />
          </DialogContent>
        </Dialog>

        {isFullWorkbenchActive && (
          <div className="solir-main-safe-canvas relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-card">
            <WorkbenchPanel />
            {toast}
          </div>
        )}

        {!isFullWorkbenchActive && (
          <main className="solir-main-safe-canvas relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
            <NativeComponentSlot id="solir.toolbar" mode="region" fallback={<TopGlassBar />} />
            <Suspense fallback={null}>
              <PrimaryView />
            </Suspense>
            {toast}
          </main>
        )}

        <RightWorkbenchRegion />
        <ProjectStarter>
          <SummaryRegion />
          <NewProjectDialog />
        </ProjectStarter>
        <NativeComponentSlot
          id="solir.security-modal"
          mode="region"
          fallback={<ApprovalSecurityDialog />}
        />
        <SpotlightCommandDialog />

        <QuickPairConnectorDialog />
        <EmployeeEditorDialog />
        <AutomationEditorDialog />
      </div>
    </TooltipProvider>
  );
}
