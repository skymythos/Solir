import { ActiveSendReview } from "../SendReview";
import { lazy, Suspense, useCallback, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import type { PrimaryTab } from "@solir/stave";
import { useI18n } from "../../i18n";
import { attachAdeShortcuts } from "../../lib/adeShortcuts";
import { attachSidebarGlass } from "../../lib/macosGlassRegions";
import { NativeComponentSlot } from "../../primitives/NativeComponentRegistry";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { ApprovalSecurityDialog } from "../dialogs/ApprovalSecurityDialog";
import { AutomationEditorDialog } from "../dialogs/AutomationEditorDialog";
import { EmployeeEditorDialog } from "../dialogs/EmployeeEditorDialog";
import { NewProjectDialog } from "../dialogs/NewProjectDialog";
import { QuickPairConnectorDialog } from "../QuickPairConnectorDialog";
import { SpotlightCommandDialog } from "../dialogs/SpotlightCommandDialog";
import { SidebarContent } from "../SidebarContent";
import { TopGlassBar } from "../TopGlassBar";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { TooltipProvider } from "../ui/tooltip";
import { PanelResizeHandle } from "./PanelResizeHandle";
import { WorkbenchPanel } from "../workbench/WorkbenchPanel";
import { ChatMainCanvas } from "./WorkspaceSubViews";

const PRIMARY_VIEWS: Record<PrimaryTab, ComponentType> = {
  chat: ChatMainCanvas,
  employees: lazy(async () => ({ default: (await import("./EmployeesSubView")).EmployeesSubView })),
  automation: lazy(async () => ({
    default: (await import("./AutomationSubView")).AutomationSubView,
  })),
  market: lazy(async () => ({ default: (await import("./MarketSubView")).MarketSubView })),
  settings: lazy(async () => ({
    default: (await import("../settings/SettingsPage")).SettingsPage,
  })),
};

function RightWorkbenchRegion() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeTab = useSlice((s) => s.activeTab);
  const workbenchOpen = useSlice((s) => s.workbenchOpen);
  const layoutMode = useSlice((s) => s.workspaceLayoutMode);
  const width = useSlice((s) => s.workbenchWidth);
  const viewportClass = useSlice((s) => s.capabilities.viewportClass);
  if (activeTab !== "chat" || layoutMode !== "split" || !workbenchOpen) return null;
  const closePane = () => void dispatch({ kind: "ui.toggleWorkbench" });
  const body = <WorkbenchPanel />;
  const titleText = t("nav.workbench");

  if (viewportClass === "wide") {
    return (
      <aside
        data-testid="solir-right-panel"
        style={{ width, paddingTop: "var(--solir-safe-top, 0px)" }}
        className="relative h-full min-w-[320px] max-w-[64vw] overflow-hidden border-l border-border bg-card"
      >
        <PanelResizeHandle side="right" width={width} />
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

function DesktopSidebar() {
  const { setGlassRegions } = useStaveGraph().desktop;
  const attachGlass = useCallback(
    (el: HTMLElement | null) => attachSidebarGlass(el, setGlassRegions),
    [setGlassRegions]
  );
  const open = useSlice((s) => s.sidebarOpenDesktop);
  const sidebarWidth = useSlice((s) => s.sidebarWidth);
  if (!open) return null;
  return (
    <div className="hidden h-full shrink-0 lg:block">
      <aside
        ref={attachGlass}
        data-testid="solir-floating-sidebar"
        style={{ width: sidebarWidth }}
        className="solir-floating-glass-sidebar relative h-full overflow-hidden"
      >
        <SidebarContent />
        <PanelResizeHandle side="left" width={sidebarWidth} />
      </aside>
    </div>
  );
}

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
  const isFullWorkbenchActive = activeTab === "chat" && layoutMode === "full" && hasSelectedTab;

  const attachRootShortcuts = (el: HTMLDivElement | null) => {
    if (!el) return;
    return attachAdeShortcuts(dispatch, graph.getState);
  };

  return (
    <TooltipProvider delayDuration={250}>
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
          <div className="solir-main-safe-canvas flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-card">
            <WorkbenchPanel />
          </div>
        )}

        {!isFullWorkbenchActive && (
          <main className="solir-main-safe-canvas relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
            <NativeComponentSlot id="solir.toolbar" mode="region" fallback={<TopGlassBar />} />
            <Suspense fallback={null}>
              <PrimaryView />
            </Suspense>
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

        <RightWorkbenchRegion />
        <NativeComponentSlot
          id="solir.security-modal"
          mode="region"
          fallback={<ApprovalSecurityDialog />}
        />
        <SpotlightCommandDialog />
        <NewProjectDialog />
        <ActiveSendReview />
        <QuickPairConnectorDialog />
        <EmployeeEditorDialog />
        <AutomationEditorDialog />
      </div>
    </TooltipProvider>
  );
}
