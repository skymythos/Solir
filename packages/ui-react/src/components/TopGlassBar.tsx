import { useTranslation } from "react-i18next";
import { FolderGit2, Menu, PanelLeft } from "lucide-react";
import { useI18n } from "../i18n";
import { LiquidGlassSurface } from "../primitives/LiquidGlassSurface";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { P2PStatusPopover } from "./TopBarMenus";
import { TopBarWorkbenchMenu } from "./TopBarWorkbenchMenu";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

function TopBarContextBreadcrumb() {
  const { t } = useI18n();
  const activeTab = useSlice((s) => s.activeTab);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const projects = useSlice((s) => s.projects);
  const sessions = useSlice((s) => s.sessions);

  if (activeTab !== "chat") return null;

  const activeProject = projects.find((project) => project.id === activeProjectId);
  if (activeProject) {
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <FolderGit2 className="size-3.5 shrink-0" />
        <span className="truncate font-medium text-foreground">{activeProject.name}</span>
        {activeProject.branch && (
          <>
            <span className="text-border-strong">/</span>
            <span className="truncate font-mono text-[11px]">{activeProject.branch}</span>
          </>
        )}
      </div>
    );
  }

  const activeSession = sessions.find((session) => session.id === activeSessionId);
  if (!activeSession || !activeSession.title || activeSession.title === t("sidebar.newChat")) {
    return null;
  }

  return (
    <span className="truncate text-xs font-medium text-muted-foreground">
      {activeSession.title}
    </span>
  );
}

export function TopGlassBar() {
  const dispatch = useDispatch();
  const { t: tNat } = useTranslation(["web", "native"]);
  const activeTab = useSlice((s) => s.activeTab);
  const sidebarOpenDesktop = useSlice((s) => s.sidebarOpenDesktop);

  return (
    <header
      data-tauri-drag-region
      data-sidebar-open={String(sidebarOpenDesktop)}
      className="solir-macos-topbar-safe sticky top-0 z-30 flex h-12 select-none items-center justify-between gap-2 bg-background/80 px-3 backdrop-blur-md sm:px-4"
    >
      <div className="flex min-w-0 shrink items-center gap-1.5 sm:gap-2">
        <Button
          variant="outline"
          size="icon"
          aria-label={tNat("native:toolbar.openDrawer")}
          className="solir-glass-surface shrink-0 rounded-full lg:hidden"
          onClick={() => void dispatch({ kind: "ui.setMobileDrawer", open: true })}
        >
          <Menu className="size-4" />
        </Button>

        {!sidebarOpenDesktop && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                aria-label={tNat("native:toolbar.expandSidebar")}
                className="solir-glass-surface hidden shrink-0 rounded-full lg:inline-flex"
                onClick={() => void dispatch({ kind: "ui.toggleSidebar" })}
              >
                <PanelLeft className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{tNat("native:toolbar.expandSidebar")}</TooltipContent>
          </Tooltip>
        )}

        <TopBarContextBreadcrumb />
      </div>

      <div data-tauri-drag-region className="h-full min-w-2 flex-1" />

      <div className="flex shrink-0 items-center gap-1">
        <LiquidGlassSurface
          cornerRadius={999}
          blur={3}
          tint={0.76}
          contentClassName="flex flex-nowrap items-center gap-0.5 p-1 sm:gap-1"
        >
          <P2PStatusPopover />
          {activeTab === "chat" && <TopBarWorkbenchMenu />}
        </LiquidGlassSurface>
      </div>
    </header>
  );
}
