import { useTranslation } from "react-i18next";
import { Menu, PanelLeft } from "lucide-react";
import { LiquidGlassSurface } from "../primitives/LiquidGlassSurface";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { P2PStatusPopover } from "./TopBarMenus";
import { ConnectorStatusPopover } from "./ConnectorStatusPopover";
import { TopBarWorkbenchMenu } from "./TopBarWorkbenchMenu";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

export function TopGlassBar() {
  const dispatch = useDispatch();
  const { t: tNat } = useTranslation(["web", "native"]);
  const activeTab = useSlice((s) => s.activeTab);
  const runtimeMode = useSlice((s) => s.runtimeMode);
  const sidebarOpenDesktop = useSlice((s) => s.sidebarOpenDesktop);
  const workbenchOpen = useSlice((s) => s.workbenchOpen);
  const sideChatOpen = useSlice((s) => s.sideChatOpen);
  const layoutMode = useSlice((s) => s.workspaceLayoutMode);

  const isSplitPaneOpen =
    activeTab === "chat" && ((layoutMode === "split" && workbenchOpen) || sideChatOpen);
  const showTrailingCapsule = !isSplitPaneOpen && (runtimeMode !== "live" || activeTab === "chat");

  return (
    <header
      data-tauri-drag-region
      data-sidebar-open={String(sidebarOpenDesktop)}
      className="solir-macos-topbar-safe solir-macos-drag-strip sticky top-0 z-30 flex h-14 shrink-0 select-none items-center justify-between gap-2 px-3 sm:px-3.5"
    >
      <div className="flex min-w-0 shrink items-center gap-1.5">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={tNat("native:toolbar.openDrawer")}
          className="solir-glass-surface shrink-0 rounded-full lg:hidden"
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
      </div>

      <div data-tauri-drag-region className="h-full min-w-2 flex-1" />

      {showTrailingCapsule && (
        <div className="flex shrink-0 items-center gap-1">
          <LiquidGlassSurface
            cornerRadius={999}
            blur={3}
            tint={0.76}
            contentClassName="flex flex-nowrap items-center gap-0.5 p-0.5"
          >
            <ConnectorStatusPopover />
            <P2PStatusPopover />
            {activeTab === "chat" && <TopBarWorkbenchMenu />}
          </LiquidGlassSurface>
        </div>
      )}
    </header>
  );
}
