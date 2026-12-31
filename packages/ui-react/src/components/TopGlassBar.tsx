import { ProjectMark } from "./ui/ProjectMark";
import { ThreadMenuItems } from "./ThreadMenuItems";
import { localProjectMain } from "@solir/stave";
import { LiquidGlassSurface } from "../primitives/LiquidGlassSurface";
import { ThreadRuntimeControl } from "./ThreadControls";
import { useTranslation } from "react-i18next";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "./ui/dropdown-menu";
import { Menu, PanelLeft, GitBranch, ChevronDown, MessageSquarePlus, Search } from "lucide-react";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { P2PStatusPopover } from "./TopBarMenus";
import { ConnectorStatusPopover } from "./ConnectorStatusPopover";
import { TopBarWorkbenchMenu } from "./WorkspaceLayoutControls";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

function HistoryMenu() {
  const dispatch = useDispatch();
  const { t } = useTranslation("web");
  const session = useSlice((s) => s.sessions.find((row) => row.id === s.activeSessionId));
  if (!session || session.sideChat || session.sshHostId || session.executionEnv === "remote")
    return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" type="button" aria-label={t("history.menu")}>
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem
          onSelect={() => void dispatch({ kind: "conversation.find", action: "open" })}
        >
          <Search />
          {t("chatFind.title")}
          <span className="ml-auto pl-6 text-xs text-muted-foreground">⌘F</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void dispatch({ kind: "sidechat.open" })}>
          <MessageSquarePlus />
          {t("sidechat.start")}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!session.eventCount}
          onSelect={() => void dispatch({ kind: "history.action", action: "fork" })}
        >
          <GitBranch />
          {t("history.fork")}
        </DropdownMenuItem>
        <ThreadMenuItems session={session} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SessionHeading() {
  const { t } = useTranslation("web");
  const tasksOverviewOpen = useSlice((s) => s.projectOverview !== null);
  const projectId = useSlice((s) => s.activeProjectId);
  const main = useSlice(localProjectMain);
  const title = useSlice((s) => s.sessions.find((item) => item.id === s.activeSessionId)?.title);
  const name = useSlice((s) => s.projects.find((item) => item.id === projectId)?.name);
  let heading = (main && name) || title;
  if (projectId && tasksOverviewOpen) heading = t("projectTabs.tasksOverview");
  if (!heading) return null;
  return (
    <>
      {main && !tasksOverviewOpen && <ProjectMark name={name || heading} />}
      <h1
        data-testid="solir-session-heading"
        className="truncate px-1 text-[14px] font-semibold text-foreground/95"
        title={heading}
      >
        {heading}
      </h1>
      {!tasksOverviewOpen && <HistoryMenu />}
    </>
  );
}

export function TopGlassBar() {
  const dispatch = useDispatch();
  const { t: tNat } = useTranslation(["web", "native"]);
  const viewKey = useSlice((s) => s.sessionViewKey);
  const activeTab = useSlice((s) => s.activeTab);
  const runtimeMode = useSlice((s) => s.runtimeMode);
  const sidebarOpenDesktop = useSlice((s) => s.sidebarOpenDesktop);
  const workbenchOpen = useSlice((s) => s.workbenchOpen);
  const layoutMode = useSlice((s) => s.workspaceLayoutMode);

  const isSplitPaneOpen = activeTab === "chat" && layoutMode === "split" && workbenchOpen;
  const showUtilities = !isSplitPaneOpen && (runtimeMode !== "live" || activeTab === "chat");

  const utilities = (
    <>
      <ConnectorStatusPopover />
      <P2PStatusPopover />
      {activeTab === "chat" && <TopBarWorkbenchMenu />}
    </>
  );
  let controls = utilities;
  if (runtimeMode !== "live")
    controls = (
      <LiquidGlassSurface cornerRadius={16} contentClassName="flex items-center gap-1 p-0.5">
        {utilities}
      </LiquidGlassSurface>
    );
  return (
    <header
      data-tauri-drag-region="deep"
      data-sidebar-open={String(sidebarOpenDesktop)}
      className="solir-macos-topbar-safe solir-macos-drag-strip sticky top-0 z-30 flex h-12 shrink-0 select-none items-center justify-between gap-2 px-3 sm:px-3.5"
    >
      <div className="flex min-w-0 shrink items-center gap-1.5">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={tNat("native:toolbar.openDrawer")}
          className="shrink-0 border-0 bg-transparent shadow-none lg:hidden"
          onClick={() => void dispatch({ kind: "ui.setMobileDrawer", open: true })}
        >
          <Menu className="size-3.5" />
        </Button>

        {!sidebarOpenDesktop && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={tNat("native:toolbar.expandSidebar")}
                className="hidden size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground/60 transition-colors hover:bg-foreground/[0.06] hover:text-foreground lg:inline-flex"
                onClick={() => void dispatch({ kind: "ui.toggleSidebar" })}
              >
                <PanelLeft className="size-[15px]" strokeWidth={1.65} />
              </button>
            </TooltipTrigger>
            <TooltipContent>{tNat("native:toolbar.expandSidebar")}</TooltipContent>
          </Tooltip>
        )}
        {activeTab === "chat" && (
          <>
            <SessionHeading />
            <ThreadRuntimeControl key={viewKey} />
          </>
        )}
      </div>

      <div className="h-full min-w-2 flex-1" />

      {showUtilities && <div className="flex shrink-0 items-center gap-1">{controls}</div>}
    </header>
  );
}
