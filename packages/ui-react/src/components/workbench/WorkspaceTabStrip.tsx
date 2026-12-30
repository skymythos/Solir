import { useSideChatLabels } from "../conversation/sideChatLabels";
import { SummaryToggle } from "../TopBarWorkbenchMenu";
import { tabCountLabel, WorkspaceLayoutControls } from "../WorkspaceLayoutControls";
import { useTabMenu } from "../ui/useTabMenu";
import { useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, FileCode2, MessageSquare, Plus, RotateCcw } from "lucide-react";
import { detachedTabId, WORKSPACE_CHAT_HOME_TAB_ID } from "@solir/stave";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import {
  computeKeyboardReorderedTabIds,
  computeReorderedTabIds,
} from "../../lib/workspaceTabOrder";
import { WorkspaceTabPill } from "./WorkspaceTabPill";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { tabMeta, workspaceLabel } from "../../lib/workbenchTools";

function TabListMenu() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const openTabs = useSlice((s) => s.workspaceTabs);
  const activeId = useSlice((s) => s.activeWorkspaceTabId);
  const browserTabs = useSlice((s) => s.browserTabs);
  const menu = useTabMenu();
  const full = useSlice((s) => s.workspaceLayoutMode === "full");
  const closed = useSlice((s) => s.closedTabUndoStack.length);
  const labels = useSideChatLabels();
  const count = tabCountLabel(t, openTabs.length);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={count}
          title={count}
          className="text-muted-foreground"
        >
          <ChevronDown className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        {...menu}
        align="end"
        className="solir-thin-scroll max-h-[var(--radix-dropdown-menu-content-available-height)] w-60 overflow-y-auto"
      >
        {full && (
          <DropdownMenuItem
            onSelect={() =>
              void dispatch({ kind: "workspaceTab.select", tabId: WORKSPACE_CHAT_HOME_TAB_ID })
            }
          >
            <MessageSquare className="size-4" />
            {t("tabs.focusChat")}
          </DropdownMenuItem>
        )}
        {openTabs.map((tab) => {
          const Icon = tabMeta(tab.kind)?.icon ?? FileCode2;
          return (
            <DropdownMenuItem
              key={tab.id}
              onSelect={() => void dispatch({ kind: "workspaceTab.select", tabId: tab.id })}
            >
              <Icon className="size-4 shrink-0" />
              <span className="flex-1 truncate">
                {workspaceLabel(tab, {
                  tabs: openTabs,
                  browsers: browserTabs,
                  t,
                  sideChatLabels: labels,
                })}
              </span>
              {tab.id === activeId && <Check className="size-4 shrink-0" />}
            </DropdownMenuItem>
          );
        })}
        {closed > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void dispatch({ kind: "workspaceTab.undoClose" })}>
              <RotateCcw className="size-4" />
              {t("tabs.reopenClosedAria")}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function moveTabFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  if (!(event.target instanceof HTMLButtonElement) || event.target.getAttribute("role") !== "tab")
    return;
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const index = tabs.indexOf(event.target);
  const targets: Record<string, number> = {
    ArrowLeft: (index + tabs.length - 1) % tabs.length,
    ArrowRight: (index + 1) % tabs.length,
    Home: 0,
    End: tabs.length - 1,
  };
  const next = tabs[targets[event.key] ?? -1];
  if (!next) return;
  event.preventDefault();
  next.focus();
  next.click();
}

export function WorkspaceTabStrip({
  actionsRef,
}: {
  actionsRef?: (node: HTMLDivElement | null) => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const labels = useSideChatLabels();
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const activeWorkspaceTabId = useSlice((s) => s.activeWorkspaceTabId);
  const sessionId = useSlice((s) => s.activeSessionId);
  const detachedTabIds = useSlice((s) => s.detachedTabIds);
  const browserTabs = useSlice((s) => s.browserTabs);
  const full = useSlice((s) => s.workspaceLayoutMode === "full");
  const sidebarOpenDesktop = useSlice((s) => s.sidebarOpenDesktop);
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const [dropTargetTabId, setDropTargetTabId] = useState<string | null>(null);

  const clearDrag = () => {
    setDraggedTabId(null);
    setDropTargetTabId(null);
  };

  const handleDropTab = (transferredId: string, targetId: string) => {
    const sourceId = draggedTabId || transferredId;
    clearDrag();
    const nextIds = computeReorderedTabIds(workspaceTabs, sourceId, targetId);
    if (nextIds) void dispatch({ kind: "workspaceTab.reorder", tabIds: nextIds });
  };

  const handleKeyboardReorder = (tabId: string, direction: "left" | "right") => {
    const nextIds = computeKeyboardReorderedTabIds(workspaceTabs, tabId, direction);
    if (nextIds) void dispatch({ kind: "workspaceTab.reorder", tabIds: nextIds });
  };

  const openFreshNewTab = () => void dispatch({ kind: "workspaceTab.new" });

  return (
    <div
      data-testid="solir-workspace-tab-strip"
      data-tauri-drag-region="deep"
      data-sidebar-open={String(sidebarOpenDesktop)}
      className={cn(
        "solir-macos-drag-strip @container/strip flex h-12 min-w-0 shrink-0 select-none items-center gap-1 border-b border-border/70 px-2",
        full && "solir-macos-topbar-safe"
      )}
    >
      <div
        role="tablist"
        data-tauri-drag-region="false"
        tabIndex={-1}
        onKeyDown={moveTabFocus}
        className="flex min-w-0 items-center gap-1 overflow-x-auto overscroll-x-contain py-1 [scrollbar-width:none]"
      >
        {workspaceTabs.map((tab) => (
          <WorkspaceTabPill
            key={tab.id}
            tab={tab}
            label={workspaceLabel(tab, {
              tabs: workspaceTabs,
              browsers: browserTabs,
              t,
              sideChatLabels: labels,
            })}
            isActive={activeWorkspaceTabId === tab.id}
            isDetached={detachedTabIds.includes(detachedTabId(sessionId, tab.id))}
            isDragging={draggedTabId === tab.id}
            isDropTarget={dropTargetTabId === tab.id && draggedTabId !== tab.id}
            onDragStartTab={setDraggedTabId}
            onDragOverTab={setDropTargetTabId}
            onDropTab={handleDropTab}
            onDragEndTab={clearDrag}
            onKeyboardReorder={handleKeyboardReorder}
          />
        ))}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        data-testid="solir-workspace-add-tab-btn"
        aria-label={t("tabs.newTabAria")}
        title={t("tabs.newTabAria")}
        onClick={openFreshNewTab}
        className="shrink-0 text-muted-foreground hover:text-foreground"
      >
        <Plus className="size-3.5" />
      </Button>
      <div className="ml-auto flex shrink-0 items-center gap-0.5 pl-1">
        <div
          ref={actionsRef}
          className="me-0.5 flex items-center gap-0.5 border-e border-border pe-1 empty:hidden"
        />
        <TabListMenu />
        <SummaryToggle />
        <WorkspaceLayoutControls />
      </div>
    </div>
  );
}
