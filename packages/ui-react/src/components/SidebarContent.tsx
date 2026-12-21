import { useMemo, useState, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { PanelLeft, Search, SquarePen, X } from "lucide-react";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { useSidebarGroups } from "./sidebarGroups";
import { ReviewRailDrawer } from "./ReviewRailDrawer";
import { SidebarNavigation, SidebarMenu, ACTION, ICON } from "./SidebarNavigation";
import { SidebarApprovalInbox, SidebarPinnedThreads } from "./SidebarPinnedThreads";
import { SidebarProjectsSection } from "./SidebarProjectsSection";
import { SidebarRemoteSection } from "./SidebarRemoteSection";
import { SidebarClock, SidebarSessionRow } from "./SidebarSessionRow";
import { PluginSlotPanels } from "./workspace/MarketPluginPanelRenderer";
import { Input } from "./ui/primitives";

function SidebarHeader({ mobile }: { mobile: boolean }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  return (
    <header className="shrink-0 px-2">
      <div
        data-tauri-drag-region
        className="solir-macos-sidebar-drag-strip solir-macos-drag-strip flex h-11 items-center justify-end px-1"
      >
        <SidebarMenu />
        {!mobile && (
          <button
            type="button"
            aria-label={t("nav.collapseSidebar")}
            title={t("nav.collapseSidebar")}
            onClick={() => void dispatch({ kind: "ui.toggleSidebar" })}
            className={ICON}
          >
            <PanelLeft className="size-[17px]" />
          </button>
        )}
      </div>
      <SidebarQuickActions />
    </header>
  );
}

function SidebarQuickActions() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const [searchOpen, setSearchOpen] = useState(false);
  const restoreFocus = useRef(false);
  const searchButton = (button: HTMLButtonElement | null) => {
    if (!button || !restoreFocus.current) return;
    restoreFocus.current = false;
    button.focus({ preventScroll: true });
  };
  const query = useSlice((s) => s.searchQuery);
  const closeSearch = () => {
    restoreFocus.current = true;
    setSearchOpen(false);
    void dispatch({ kind: "nav.setSearch", query: "" });
  };
  const searching = searchOpen || query.length > 0;
  const handleSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      closeSearch();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "Enter") return;
    const result = event.currentTarget
      .closest("[data-sidebar-root]")
      ?.querySelector<HTMLButtonElement>(
        "[data-sidebar-tree] button[data-sidebar-row]:not([data-search-parent])"
      );
    if (!result) return;
    event.preventDefault();
    if (event.key === "ArrowDown") {
      result.focus();
      return;
    }
    if (!query.trim()) return;
    result.click();
    closeSearch();
  };
  return (
    <>
      <div className="mb-2 flex h-10 items-center justify-between pl-2">
        <h2 className="text-[18px] font-semibold tracking-tight">Solir</h2>
        {!searching && (
          <button
            type="button"
            ref={searchButton}
            className={ICON}
            aria-label={t("sidebar.search")}
            aria-expanded={searching}
            onClick={() => setSearchOpen(true)}
          >
            <Search className="size-[17px]" />
          </button>
        )}
      </div>
      <NewConversation onCreate={closeSearch} />
      {searching && (
        <div className="relative flex h-[34px] items-center">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            data-sidebar-search=""
            ref={focusSearch}
            aria-label={tNat("native:sidebar.searchAria")}
            value={query}
            onChange={(e) => void dispatch({ kind: "nav.setSearch", query: e.target.value })}
            onKeyDown={handleSearchKey}
            placeholder={t("sidebar.searchPlaceholder")}
            className="h-8 rounded-lg border-transparent bg-foreground/[0.055] pr-8 pl-9 text-[13px] shadow-none"
          />
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={closeSearch}
            className="absolute top-1/2 right-1 inline-flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
    </>
  );
}

function focusSearch(input: HTMLInputElement | null) {
  input?.focus({ preventScroll: true });
}

function SidebarTree() {
  const { t } = useI18n();
  const { groups, env, clusterId, query } = useSidebarGroups();
  const approvals = useSlice((s) => s.approvalsById);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const pending = useMemo(
    () =>
      new Set(
        Object.values(approvals)
          .filter((a) => a.status === "pending")
          .map((a) => a.sessionId ?? "")
      ),
    [approvals]
  );
  const empty = Object.values(groups).every((group) => group.length === 0);
  return (
    <div
      data-testid="solir-code-mode-tree"
      className="solir-thin-scroll min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto overscroll-contain px-2 pb-3"
      data-sidebar-tree=""
    >
      <SidebarApprovalInbox />
      <SidebarPinnedThreads
        sessions={groups.pinned}
        favorites={groups.favorites}
        pending={pending}
      />
      {env !== "remote" && (
        <SidebarProjectsSection groups={groups.local} query={query} pending={pending} />
      )}
      {groups.recent.length > 0 && (
        <section aria-label={t("sidebar.recent")} className="space-y-0.5">
          <h2 className="flex h-7 items-center px-2.5 text-xs font-medium text-muted-foreground">
            {t("sidebar.recent")}
          </h2>
          {groups.recent.map((sess) => (
            <SidebarSessionRow
              key={sess.id}
              sess={sess}
              source="recent"
              pending={pending.has(sess.id)}
            />
          ))}
        </section>
      )}
      {env !== "local" && clusterId && (
        <SidebarRemoteSection
          groups={groups.remote}
          standaloneChats={groups.remoteChats}
          pending={pending}
        />
      )}
      {query && empty && (
        <p className="px-2.5 text-xs text-muted-foreground">{t("sidebar.noMatches")}</p>
      )}
      <PluginSlotPanels slot="sidebar_tab" projectId={activeProjectId} />
    </div>
  );
}

export function SidebarContent({ inMobileSheet = false }: { inMobileSheet?: boolean }) {
  const review = useSlice((s) => s.reviewRailOpen);
  return (
    <>
      <div
        data-sidebar-root=""
        hidden={review}
        className="flex h-full w-full min-w-0 flex-col overflow-hidden [&[hidden]]:hidden"
      >
        <SidebarHeader mobile={inMobileSheet} />
        <div className="shrink-0 px-2 pb-3">
          <SidebarNavigation placement="main" />
        </div>
        <SidebarClock>
          <SidebarTree />
        </SidebarClock>
        <footer className="shrink-0 px-2 pt-1 pb-2">
          <SidebarNavigation placement="footer" />
        </footer>
      </div>
      {review && <ReviewRailDrawer inMobileSheet={inMobileSheet} />}
    </>
  );
}

function NewConversation({ onCreate }: { onCreate: () => void }) {
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const dispatch = useDispatch();
  return (
    <button
      type="button"
      className={ACTION + " w-full font-medium"}
      title={tNat("native:sidebar.newQuickChatAria")}
      onClick={() => {
        onCreate();
        void dispatch({ kind: "session.create", title: t("sidebar.newChat") });
      }}
    >
      <SquarePen className="size-4" />
      {t("sidebar.newChat")}
    </button>
  );
}
