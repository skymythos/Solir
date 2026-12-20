import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Plus, RotateCcw } from "lucide-react";
import { detachedTabId, WORKSPACE_NEW_TAB_KIND } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { computeKeyboardReorderedTabIds, computeReorderedTabIds } from "./workspaceTabOrder";
import { resolveTabLabel, WorkspaceTabPill } from "./WorkspaceTabPill";

function buildNewTabIntent(
  title: string,
  order: number,
  activeProjectId: string | null,
  activeWorkspaceTabId: string
) {
  return {
    kind: "workspaceTab.upsert" as const,
    activate: true,
    tab: {
      id: `tab-new-${Date.now().toString(36)}`,
      kind: WORKSPACE_NEW_TAB_KIND,
      title,
      projectId: activeProjectId ?? undefined,
      order,
      isPreview: false,
      openerTabId: activeWorkspaceTabId || undefined,
    },
  };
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

export function WorkspaceTabStrip({ trailingActions }: { trailingActions?: ReactNode }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const activeWorkspaceTabId = useSlice((s) => s.activeWorkspaceTabId);
  const sessionId = useSlice((s) => s.activeSessionId);
  const detachedTabIds = useSlice((s) => s.detachedTabIds);
  const closedCount = useSlice((s) => s.closedTabUndoStack.length);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const browserTabs = useSlice((s) => s.browserTabs);
  const titleFor = (targetId?: string) => {
    const b = browserTabs.find((item) => item.tabId === targetId);
    return b?.title || b?.url;
  };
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

  const openFreshNewTab = () =>
    void dispatch(
      buildNewTabIntent(
        t("tabs.newTab"),
        workspaceTabs.length,
        activeProjectId,
        activeWorkspaceTabId
      )
    );

  return (
    <div
      data-testid="solir-workspace-tab-strip"
      className="flex h-12 min-w-0 shrink-0 items-center gap-1 border-b border-border/70 px-2"
    >
      <div
        role="tablist"
        tabIndex={-1}
        onKeyDown={moveTabFocus}
        className="flex min-w-0 items-center gap-1 overflow-x-auto overscroll-x-contain py-1 [scrollbar-width:none]"
      >
        {workspaceTabs.map((tab) => (
          <WorkspaceTabPill
            key={tab.id}
            tab={tab}
            label={resolveTabLabel(tab, titleFor(tab.targetId), t)}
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
        {closedCount > 0 && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("tabs.reopenClosedAria")}
            title={t("tabs.reopenClosedAria")}
            onClick={() => void dispatch({ kind: "workspaceTab.undoClose" })}
          >
            <RotateCcw className="size-3" />
          </Button>
        )}
        {trailingActions}
      </div>
    </div>
  );
}
