import { useTranslation } from "react-i18next";
import { PanelLeftClose, Pin, Plus, Search, Settings, ShieldAlert, Sparkles } from "lucide-react";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { ReviewRailDrawer } from "./ReviewRailDrawer";
import { SidebarModeSwitcher } from "./SidebarModeSwitcher";
import { SidebarPinnedDestinations } from "./SidebarPinnedDestinations";
import { SidebarProjectsSection } from "./SidebarProjectsSection";
import { SidebarSessionSection } from "./SidebarSessionSection";
import { Button } from "./ui/button";
import { Input, ScrollArea, Separator } from "./ui/primitives";

function pinnedRowClass(isActive: boolean): string {
  if (isActive) {
    return "bg-accent font-medium text-foreground";
  }
  return "text-muted-foreground hover:bg-secondary/75 hover:text-foreground";
}

function searchInputId(inMobileSheet: boolean): string {
  if (inMobileSheet) return "solir-search-mobile";
  return "solir-search-desktop";
}

function settingsButtonVariant(isActive: boolean): "secondary" | "ghost" {
  if (isActive) return "secondary";
  return "ghost";
}

function SidebarPinnedTabsSection() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const activeWorkspaceTabId = useSlice((s) => s.activeWorkspaceTabId);
  const pinnedTabs = workspaceTabs.filter((tab) => tab.pinned && !tab.isPreview);

  if (pinnedTabs.length === 0) return null;

  return (
    <section aria-label={t("ade.pinnedSection")}>
      <div className="mb-1 flex items-center gap-1.5 px-2">
        <Pin className="size-3 text-muted-foreground" />
        <span className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          {t("ade.pinnedSection")}
        </span>
      </div>
      <div className="space-y-0.5">
        {pinnedTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => void dispatch({ kind: "workspaceTab.select", tabId: tab.id })}
            className={cn(
              "flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 text-left text-xs transition-colors",
              pinnedRowClass(tab.id === activeWorkspaceTabId)
            )}
          >
            <span className="min-w-0 truncate">{tab.title}</span>
            <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground">
              {tab.kind}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function SidebarFooter() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeTab = useSlice((s) => s.activeTab);
  const pendingApprovalCount = useSlice(
    (s) => Object.values(s.approvalsById).filter((a) => a.status === "pending").length
  );

  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2.5">
      <Button
        variant={settingsButtonVariant(activeTab === "settings")}
        size="sm"
        onClick={() => void dispatch({ kind: "ade.selectDestination", destination: "settings" })}
      >
        <Settings className="size-3.5" />
        <span>{t("sidebar.settings")}</span>
      </Button>
      {pendingApprovalCount > 0 && (
        <button
          type="button"
          onClick={() => void dispatch({ kind: "ade.selectDestination", destination: "review" })}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[var(--warn)]/16 px-2.5 py-1 text-[11px] font-medium text-[var(--warn)] hover:bg-[var(--warn)]/25"
        >
          <ShieldAlert className="size-3" />
          <span>
            {pendingApprovalCount} {t("sidebar.pendingCount")}
          </span>
        </button>
      )}
    </div>
  );
}

function SidebarBrandHeader({ inMobileSheet }: { inMobileSheet: boolean }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  return (
    <>
      {!inMobileSheet && (
        <div
          data-tauri-drag-region
          className="solir-macos-sidebar-drag-strip hidden h-12 shrink-0 select-none items-center justify-end px-3"
        >
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("nav.collapseSidebar")}
            onClick={() => void dispatch({ kind: "ui.toggleSidebar" })}
          >
            <PanelLeftClose className="size-3.5" />
          </Button>
        </div>
      )}
      <div
        data-tauri-drag-region
        className="flex select-none items-center justify-between px-3 pt-2 pb-1.5"
      >
        <div className="flex items-center gap-2">
          <div className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-xs">
            <Sparkles className="size-3.5" />
          </div>
          <span className="font-sans text-[15px] font-semibold tracking-tight text-foreground">
            Solir
          </span>
        </div>
        {!inMobileSheet && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("nav.collapseSidebar")}
            className="[html[data-solir-immersive='macos']_&]:hidden"
            onClick={() => void dispatch({ kind: "ui.toggleSidebar" })}
          >
            <PanelLeftClose className="size-3.5" />
          </Button>
        )}
      </div>
    </>
  );
}

export function SidebarContent({ inMobileSheet = false }: { inMobileSheet?: boolean }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const searchQuery = useSlice((s) => s.searchQuery);
  const adeMode = useSlice((s) => s.adeMode);
  const reviewRailOpen = useSlice((s) => s.reviewRailOpen);
  const normalizedQuery = searchQuery.trim().toLowerCase();

  if (reviewRailOpen) {
    return <ReviewRailDrawer inMobileSheet={inMobileSheet} />;
  }

  const inputId = searchInputId(inMobileSheet);

  return (
    <div className="flex h-full w-full min-w-0 flex-col overflow-hidden">
      <SidebarBrandHeader inMobileSheet={inMobileSheet} />

      <div className="space-y-2 px-3 pb-2.5">
        <SidebarModeSwitcher />
        <SidebarPinnedDestinations />
        <Button
          variant="outline"
          className="w-full justify-start gap-2 bg-card/85"
          onClick={() => void dispatch({ kind: "session.create", title: t("sidebar.newChat") })}
        >
          <Plus className="size-3.5 text-primary" />
          <span>{t("sidebar.newChat")}</span>
        </Button>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <label htmlFor={inputId} className="sr-only">
            {t("sidebar.searchPlaceholder")}
          </label>
          <Input
            id={inputId}
            aria-label={tNat("native:sidebar.searchAria")}
            value={searchQuery}
            onChange={(e) => void dispatch({ kind: "nav.setSearch", query: e.target.value })}
            placeholder={t("sidebar.searchPlaceholder")}
            className="pl-8 text-xs"
          />
        </div>
      </div>

      <Separator />

      <ScrollArea className="flex-1 px-2 py-2.5">
        <div className="space-y-4">
          {adeMode === "chat" && (
            <div data-testid="solir-chat-mode-list" className="space-y-3">
              <p className="px-2 text-[11px] text-muted-foreground">{t("ade.chatModeSubtitle")}</p>
              <SidebarSessionSection query={normalizedQuery} includeProjectSessions={false} />
            </div>
          )}
          {adeMode === "code" && (
            <div data-testid="solir-code-mode-tree" className="space-y-4">
              <SidebarPinnedTabsSection />
              <SidebarProjectsSection query={normalizedQuery} />
              <SidebarSessionSection query={normalizedQuery} includeProjectSessions={false} />
            </div>
          )}
        </div>
      </ScrollArea>

      <Separator />
      <SidebarFooter />
    </div>
  );
}
