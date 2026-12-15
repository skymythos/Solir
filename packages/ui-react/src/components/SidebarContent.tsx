import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PanelLeft, Pin, Search, Settings, ShieldAlert, SquarePen, X } from "lucide-react";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { ReviewRailDrawer } from "./ReviewRailDrawer";
import { SidebarEnvFilterBar } from "./SidebarEnvFilterBar";
import { SidebarPinnedDestinations } from "./SidebarPinnedDestinations";
import { SidebarApprovalInbox, SidebarPinnedThreads } from "./SidebarPinnedThreads";
import { SidebarProjectsSection } from "./SidebarProjectsSection";
import { SidebarRemoteSection } from "./SidebarRemoteSection";
import { SidebarSessionSection } from "./SidebarSessionSection";
import { PluginSlotPanels } from "./workspace/MarketPluginPanelRenderer";
import { Input, ScrollArea } from "./ui/primitives";

function sidebarRowClass(isActive: boolean): string {
  if (isActive) return "bg-foreground/[0.08] font-medium text-foreground";
  return "text-foreground/75 hover:bg-foreground/[0.05] hover:text-foreground";
}

function searchInputId(inMobileSheet: boolean): string {
  if (inMobileSheet) return "solir-search-mobile";
  return "solir-search-desktop";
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
      <div className="mb-1 flex items-center gap-1.5 px-2.5">
        <Pin className="size-3 text-muted-foreground/80" strokeWidth={1.7} />
        <span className="text-[11.5px] font-medium text-muted-foreground/80">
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
              "flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-[9px] px-2.5 text-left text-[13px] transition-colors",
              sidebarRowClass(tab.id === activeWorkspaceTabId)
            )}
          >
            <span className="min-w-0 truncate">{tab.title}</span>
            <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{tab.kind}</span>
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
    <div className="shrink-0 pt-1">
      <div className="mx-3.5 h-px bg-foreground/[0.06]" />
      <div className="flex items-center justify-between gap-2 px-2.5 pt-1.5 pb-2.5">
        <button
          type="button"
          onClick={() => void dispatch({ kind: "ade.selectDestination", destination: "settings" })}
          className={cn(
            "flex h-[34px] flex-1 cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 text-[13px] transition-colors",
            sidebarRowClass(activeTab === "settings")
          )}
        >
          <Settings className="size-[15px] shrink-0 opacity-80" strokeWidth={1.7} />
          <span>{t("sidebar.settings")}</span>
        </button>
        {pendingApprovalCount > 0 && (
          <button
            type="button"
            onClick={() => void dispatch({ kind: "ade.selectDestination", destination: "review" })}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-destructive/14 px-2 py-0.5 text-[11px] font-medium text-destructive hover:bg-destructive/22"
          >
            <ShieldAlert className="size-3" />
            <span>
              {pendingApprovalCount} {t("sidebar.pendingCount")}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}

function SidebarTopHeader({
  inMobileSheet,
  searchOpen,
  onToggleSearch,
}: {
  inMobileSheet: boolean;
  searchOpen: boolean;
  onToggleSearch: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <>
      {!inMobileSheet && (
        <div
          data-tauri-drag-region
          className="solir-macos-sidebar-drag-strip solir-macos-drag-strip hidden h-9 shrink-0 select-none items-center justify-end pr-3.5"
        >
          <button
            type="button"
            aria-label={t("nav.collapseSidebar")}
            title={t("nav.collapseSidebar")}
            onClick={() => void dispatch({ kind: "ui.toggleSidebar" })}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-foreground/60 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
          >
            <PanelLeft className="size-[15px]" strokeWidth={1.65} />
          </button>
        </div>
      )}

      <div
        data-tauri-drag-region
        className="solir-macos-drag-strip flex h-9 shrink-0 select-none items-center justify-between px-2.5 pt-1"
      >
        <span className="pl-2.5 font-sans text-[15px] font-semibold tracking-tight text-foreground">
          Solir
        </span>
        <div className="flex items-center gap-0.5 pr-1">
          <button
            type="button"
            aria-label={t("sidebar.searchPlaceholder")}
            title={t("sidebar.searchPlaceholder")}
            aria-pressed={searchOpen}
            onClick={onToggleSearch}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-foreground/60 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
          >
            <Search className="size-[14px]" strokeWidth={1.75} />
          </button>
          {!inMobileSheet && (
            <button
              type="button"
              aria-label={t("nav.collapseSidebar")}
              title={t("nav.collapseSidebar")}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-foreground/60 transition-colors hover:bg-foreground/[0.06] hover:text-foreground [html[data-solir-immersive='macos']_&]:hidden"
              onClick={() => void dispatch({ kind: "ui.toggleSidebar" })}
            >
              <PanelLeft className="size-[15px]" strokeWidth={1.65} />
            </button>
          )}
        </div>
      </div>
    </>
  );
}

export function SidebarContent({ inMobileSheet = false }: { inMobileSheet?: boolean }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const searchQuery = useSlice((s) => s.searchQuery);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const reviewRailOpen = useSlice((s) => s.reviewRailOpen);
  const envFilter = useSlice((s) => s.sidebarEnvFilter);
  const [searchOpen, setSearchOpen] = useState(false);
  const normalizedQuery = searchQuery.trim().toLowerCase();

  if (reviewRailOpen) {
    return <ReviewRailDrawer inMobileSheet={inMobileSheet} />;
  }

  const inputId = searchInputId(inMobileSheet);
  const showSearchInput = searchOpen || searchQuery.length > 0;

  const toggleSearch = () => {
    if (showSearchInput) {
      setSearchOpen(false);
      if (searchQuery.length > 0) {
        void dispatch({ kind: "nav.setSearch", query: "" });
      }
      return;
    }
    setSearchOpen(true);
  };

  return (
    <div className="flex h-full w-full min-w-0 flex-col overflow-hidden">
      <SidebarTopHeader
        inMobileSheet={inMobileSheet}
        searchOpen={showSearchInput}
        onToggleSearch={toggleSearch}
      />

      {showSearchInput && (
        <div className="px-3 pb-2">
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
              className="h-8 rounded-lg border-transparent bg-foreground/[0.06] pr-7 pl-8 text-[12.5px] shadow-none focus-visible:border-foreground/15 focus-visible:ring-0"
            />
            {searchQuery.length > 0 && (
              <button
                type="button"
                aria-label={t("sidebar.searchPlaceholder")}
                onClick={() => void dispatch({ kind: "nav.setSearch", query: "" })}
                className="absolute top-1/2 right-1.5 inline-flex size-4 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        </div>
      )}

      <ScrollArea className="flex-1 px-2.5 pt-1 pb-2">
        <div data-testid="solir-code-mode-tree" className="space-y-4">
          <div className="space-y-0.5">
            <button
              type="button"
              title={tNat("native:sidebar.newQuickChatAria")}
              onClick={() => void dispatch({ kind: "session.create", title: t("sidebar.newChat") })}
              className="flex h-[34px] w-full cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 text-left text-[13px] text-foreground/80 transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
            >
              <SquarePen className="size-[15px] shrink-0 opacity-80" strokeWidth={1.7} />
              <span className="truncate">{t("sidebar.newChat")}</span>
            </button>
            <SidebarPinnedDestinations />
          </div>

          <SidebarApprovalInbox />
          <SidebarPinnedThreads />
          <SidebarEnvFilterBar />
          <SidebarPinnedTabsSection />
          {envFilter !== "remote" && (
            <>
              <SidebarProjectsSection query={normalizedQuery} />
              <SidebarSessionSection query={normalizedQuery} includeProjectSessions={false} />
            </>
          )}
          {envFilter !== "local" && <SidebarRemoteSection query={normalizedQuery} />}
          <PluginSlotPanels slot="sidebar_tab" projectId={activeProjectId} />
        </div>
      </ScrollArea>

      <SidebarFooter />
    </div>
  );
}
