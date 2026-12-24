import { focusChatInput } from "../../lib/adeShortcuts";
import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Command } from "lucide-react";
import type { SandboxProfileSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { ScrollArea } from "../ui/primitives";
import { executeSpotlightAction } from "./SpotlightCommandActions";
import { buildSpotlightGroups, type SpotlightItem } from "./SpotlightCommandModel";
import { SpotlightCommandGroupList, SpotlightSearchBar } from "./SpotlightCommandRow";

const EMPTY_SANDBOX_PROFILES: readonly SandboxProfileSummary[] = Object.freeze([]);

function isImeComposingEvent(e: KeyboardEvent<HTMLInputElement>): boolean {
  return Boolean(e.nativeEvent.isComposing || e.keyCode === 229);
}

function buildItemIndexMap(items: readonly SpotlightItem[]): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item) map.set(item.id, i);
  }
  return map;
}

function useSpotlightSlices() {
  const open = useSlice((s) => s.spotlightOpen);
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const selectedCli = useSlice((s) => s.selectedCli);
  const projects = useSlice((s) => s.projects);
  const sessions = useSlice((s) => s.sessions);
  const sessionSearchHits = useSlice((s) => s.sessionSearchHits);
  const sessionSearchBusy = useSlice((s) => s.sessionSearchBusy);
  const sessionSearchQuery = useSlice((s) => s.sessionSearchQuery);
  const files = useSlice((s) => s.files);
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const activeWorkspaceTabId = useSlice(
    (s) => (s.workbenchOpen && s.activeWorkspaceTabId) || undefined
  );
  const sandboxProfiles = useSlice((s) => s.sandbox?.profiles ?? EMPTY_SANDBOX_PROFILES);
  const activeSandboxProfileId = useSlice((s) => s.sandbox?.activeProfileId ?? "");
  const automations = useSlice((s) => s.automations);
  const hostApps = useSlice((s) => s.hostApps);
  return {
    open,
    activeSessionId,
    activeProjectId,
    selectedCli,
    projects,
    sessions,
    sessionSearchHits,
    sessionSearchBusy,
    sessionSearchQuery,
    files,
    workspaceTabs,
    activeWorkspaceTabId,
    sandboxProfiles,
    activeSandboxProfileId,
    automations,
    hostApps,
  };
}

function handleSpotlightKey(props: {
  readonly e: KeyboardEvent<HTMLInputElement>;
  readonly count: number;
  readonly clampedIndex: number;
  readonly activeItem: SpotlightItem | null;
  readonly onSelectIndex: (idx: number) => void;
  readonly onRunItem: (item: SpotlightItem | null) => void;
  readonly onClose: () => void;
}): void {
  const { e, count, clampedIndex } = props;
  if (isImeComposingEvent(e)) return;
  if (e.key === "ArrowDown" && count > 0) {
    e.preventDefault();
    props.onSelectIndex((clampedIndex + 1) % count);
    return;
  }
  if (e.key === "ArrowUp" && count > 0) {
    e.preventDefault();
    props.onSelectIndex((clampedIndex - 1 + count) % count);
    return;
  }
  if (e.key === "Enter") {
    e.preventDefault();
    props.onRunItem(props.activeItem);
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    props.onClose();
  }
}

function useSpotlightController() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const slices = useSpotlightSlices();
  const sideWasFocused = useRef(false);
  const focusSide = useRef<boolean | null>(null);
  const rememberFocus = () => {
    sideWasFocused.current = !!document.activeElement?.closest('[data-testid="solir-side-chat"]');
    focusSide.current = null;
  };
  const applyFocus = (event: Event) => {
    const next = focusSide.current;
    focusSide.current = null;
    if (next !== null && focusChatInput(next)) event.preventDefault();
  };
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  let sessionSearchHits = slices.sessionSearchHits;
  if (query.trim() !== slices.sessionSearchQuery) sessionSearchHits = [];
  const { groups, flatItems } = buildSpotlightGroups({ ...slices, query, t, sessionSearchHits });
  const clampedIndex = Math.min(activeIndex, Math.max(0, flatItems.length - 1));
  const activeItem = flatItems[clampedIndex] ?? null;
  const itemIndexById = buildItemIndexMap(flatItems);
  const trimmedQuery = query.trim();

  const closeSpotlight = () => {
    setQuery("");
    setActiveIndex(0);
    void dispatch({ kind: "ui.setSpotlight", open: false });
  };

  const runItem = (item: SpotlightItem | null) => {
    if (!item) return;
    closeSpotlight();
    executeSpotlightAction(item.action, {
      dispatch,
      activeSessionId: slices.activeSessionId,
      selectedCli: slices.selectedCli,
      focusChat: (goal) => {
        focusSide.current = goal === "side" || !sideWasFocused.current;
      },
      t,
    });
  };

  const handleQueryChange = (next: string) => {
    setQuery(next);
    setActiveIndex(0);
    const nextTrimmed = next.trim();
    if (nextTrimmed.length >= 2) {
      void dispatch({ kind: "session.search", query: nextTrimmed, limit: 8 });
      return;
    }
    if (slices.sessionSearchQuery.length > 0) {
      void dispatch({ kind: "session.search", query: "" });
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      closeSpotlight();
      return;
    }
    void dispatch({ kind: "ui.setSpotlight", open: true });
  };

  return {
    t,
    dispatch,
    open: slices.open,
    rememberFocus,
    applyFocus,
    sessionSearchBusy: slices.sessionSearchBusy,
    query,
    trimmedQuery,
    groups,
    flatItems,
    clampedIndex,
    activeItem,
    itemIndexById,
    setActiveIndex,
    closeSpotlight,
    runItem,
    handleQueryChange,
    handleOpenChange,
  };
}

export function SpotlightCommandDialog() {
  const { t: tNat } = useTranslation(["web", "native"]);
  const ctrl = useSpotlightController();

  return (
    <Dialog open={ctrl.open} onOpenChange={ctrl.handleOpenChange}>
      <DialogContent
        onOpenAutoFocus={ctrl.rememberFocus}
        onCloseAutoFocus={ctrl.applyFocus}
        className="max-w-xl gap-3 p-4"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Command className="size-4 text-primary" />
            <span>{ctrl.t("spotlight.title")}</span>
          </DialogTitle>
          <DialogDescription>{ctrl.t("spotlight.desc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2.5">
          <label htmlFor="solir-spotlight-input" className="sr-only">
            {ctrl.t("spotlight.title")}
          </label>
          <SpotlightSearchBar
            query={ctrl.query}
            trimmedQuery={ctrl.trimmedQuery}
            sessionSearchBusy={ctrl.sessionSearchBusy}
            ariaLabel={tNat("native:toolbar.quickCommandAria")}
            onChange={ctrl.handleQueryChange}
            onKeyDown={(e) =>
              handleSpotlightKey({
                e,
                count: ctrl.flatItems.length,
                clampedIndex: ctrl.clampedIndex,
                activeItem: ctrl.activeItem,
                onSelectIndex: ctrl.setActiveIndex,
                onRunItem: ctrl.runItem,
                onClose: ctrl.closeSpotlight,
              })
            }
            onVaultSearch={() =>
              void ctrl.dispatch({ kind: "session.search", query: ctrl.trimmedQuery, limit: 12 })
            }
          />
          <ScrollArea className="max-h-80 rounded-xl border border-border/70 bg-background/40">
            <SpotlightCommandGroupList
              groups={ctrl.groups}
              activeItemId={ctrl.activeItem?.id ?? null}
              itemIndexById={ctrl.itemIndexById}
              onHoverIndex={ctrl.setActiveIndex}
              onSelectItem={ctrl.runItem}
            />
          </ScrollArea>
        </div>
        <DialogFooter className="items-center sm:justify-between">
          <span className="text-[11px] text-muted-foreground">
            {ctrl.t("spotlight.footerHint")}
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" onClick={ctrl.closeSpotlight}>
              {ctrl.t("spotlight.cancel")}
            </Button>
            <Button
              type="button"
              onClick={() => ctrl.runItem(ctrl.activeItem)}
              disabled={!ctrl.activeItem}
            >
              {ctrl.t("spotlight.run")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
