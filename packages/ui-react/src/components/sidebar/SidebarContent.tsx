import { useMemo, useState, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Search, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { useSidebarGroups } from "./useSidebarGroups";
import { DesktopUpdate } from "./DesktopUpdate";
import {
  SidebarNavigation,
  SidebarTitleBar,
  NewConversation,
  ACTION,
  ICON,
} from "./SidebarNavigation";
import { SidebarApprovalInbox, SidebarPinnedThreads } from "./SidebarPinnedThreads";
import { SidebarHistory } from "./SidebarHistory";
import { SidebarProjectsSection } from "./SidebarProjectsSection";
import { SidebarRemoteSection } from "./SidebarRemoteSection";
import { SidebarClock } from "./SidebarClock";
import { SidebarSessionRow, SearchResultSelection } from "./SidebarSessionRow";
import { PluginSlotPanels } from "../a2ui/MarketPluginPanelRenderer";
import { Input } from "../ui/primitives";

function useSidebarSearch(mobile: boolean) {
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
  const selectResult = (result: HTMLButtonElement) => {
    if (!query.trim()) return;
    result.click();
    if (mobile || result.dataset.sidebarRow === "resource") closeSearch();
  };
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
    selectResult(result);
  };
  const field = searching && (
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
  );
  let finish;
  if (searching && !mobile) finish = closeSearch;
  return { finish, field, searchButton, searching, closeSearch, open: () => setSearchOpen(true) };
}

function SidebarQuickActions({
  mobile,
  search,
}: {
  mobile: boolean;
  search: ReturnType<typeof useSidebarSearch>;
}) {
  const { t } = useI18n();
  const { field, searchButton, searching, closeSearch, open } = search;
  const create = <NewConversation onCreate={closeSearch} />;
  if (mobile)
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
              onClick={open}
            >
              <Search className="size-[17px]" />
            </button>
          )}
        </div>
        {create}
        {field}
      </>
    );
  return (
    <>
      {create}
      <div className="flex h-[31px] flex-col justify-center">
        {!searching && (
          <button
            type="button"
            ref={searchButton}
            className={ACTION + " w-full text-foreground/75"}
            onClick={open}
          >
            <Search className="size-4 shrink-0" strokeWidth={1.7} />
            {t("sidebar.search")}
          </button>
        )}
        {field}
      </div>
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
      className="solir-thin-scroll min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto overscroll-contain px-2 pb-5"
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
      {query && <SidebarHistory empty={empty} />}
      <PluginSlotPanels slot="sidebar_tab" projectId={activeProjectId} />
    </div>
  );
}

export function SidebarContent({ inMobileSheet = false }: { inMobileSheet?: boolean }) {
  const search = useSidebarSearch(inMobileSheet);

  return (
    <div data-sidebar-root="" className="flex h-full w-full min-w-0 flex-col overflow-hidden">
      <header className="shrink-0 px-2">
        <SidebarTitleBar mobile={inMobileSheet} />
        <SidebarQuickActions mobile={inMobileSheet} search={search} />
      </header>
      <div className="shrink-0 px-2 pb-5">
        <SidebarNavigation placement="main" />
      </div>
      <SidebarClock>
        <SearchResultSelection value={search.finish}>
          <SidebarTree />
        </SearchResultSelection>
      </SidebarClock>
      <footer className="shrink-0 border-t border-border/60 px-2 pt-1.5 pb-2">
        <DesktopUpdate />
        <SidebarNavigation placement="footer" />
      </footer>
    </div>
  );
}
