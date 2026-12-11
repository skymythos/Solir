import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Menu, Package, PanelLeft, Users, Workflow } from "lucide-react";
import type { PrimaryTab } from "@solir/stave";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/utils";
import { LiquidGlassSurface } from "../primitives/LiquidGlassSurface";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { SolirLogoMark } from "./SolirLogoMark";
import { P2PStatusPopover } from "./TopBarMenus";
import { TopBarWorkbenchMenu } from "./TopBarWorkbenchMenu";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

const MODULE_TABS: ReadonlyArray<{
  readonly id: PrimaryTab;
  readonly key: MessageKey;
  readonly icon: ComponentType<{ className?: string }>;
}> = [
  { id: "chat", key: "nav.solir", icon: SolirLogoMark },
  { id: "automation", key: "nav.automation", icon: Workflow },
  { id: "employees", key: "nav.agents", icon: Users },
  { id: "market", key: "nav.marketplace", icon: Package },
];

function moduleTabButtonClass(isActive: boolean): string {
  if (isActive) return "bg-card text-foreground shadow-xs";
  return "text-muted-foreground hover:text-foreground";
}

function moduleTabLabelClass(isActive: boolean): string {
  if (isActive) return "inline whitespace-nowrap";
  return "hidden whitespace-nowrap md:inline";
}

function ModuleSwitcherPill() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeTab = useSlice((s) => s.activeTab);
  const pendingApprovalCount = useSlice(
    (s) => Object.values(s.approvalsById).filter((a) => a.status === "pending").length
  );

  return (
    <LiquidGlassSurface
      cornerRadius={999}
      blur={3}
      tint={0.76}
      className="shrink-0"
      contentClassName="flex flex-nowrap items-center gap-0.5 p-1"
    >
      {MODULE_TABS.map((item) => {
        const Icon = item.icon;
        const isActive = activeTab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => void dispatch({ kind: "nav.setTab", tab: item.id })}
            className={cn(
              "inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-xs font-medium transition-colors sm:gap-1.5 sm:px-2.5",
              moduleTabButtonClass(isActive)
            )}
          >
            <Icon className="size-3.5 shrink-0" />
            <span className={moduleTabLabelClass(isActive)}>{t(item.key)}</span>
            {item.id === "chat" && pendingApprovalCount > 0 && (
              <span
                aria-label={`${pendingApprovalCount} ${t("sidebar.pendingCount")}`}
                className="size-1.5 shrink-0 rounded-full bg-primary"
              />
            )}
          </button>
        );
      })}
    </LiquidGlassSurface>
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
      className="solir-macos-topbar-safe sticky top-0 z-30 flex h-12 select-none items-center justify-between gap-2 border-b border-border/60 bg-background/85 px-3 backdrop-blur-md sm:px-4"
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

        <ModuleSwitcherPill />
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
