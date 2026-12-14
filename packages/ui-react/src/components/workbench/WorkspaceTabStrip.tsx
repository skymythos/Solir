import { useState, type ReactNode } from "react";
import { Plus, RotateCcw } from "lucide-react";
import { WORKSPACE_NEW_TAB_KIND } from "@solir/stave";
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

export function WorkspaceTabStrip({ trailingActions }: { trailingActions?: ReactNode }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const activeWorkspaceTabId = useSlice((s) => s.activeWorkspaceTabId);
  const detachedTabIds = useSlice((s) => s.detachedTabIds);
  const closedCount = useSlice((s) => s.closedTabUndoStack.length);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const activeBrowserTitle = useSlice((s) => {
    const b = s.browserTabs.find((item) => item.tabId === s.activeBrowserTabId);
    return b?.title || b?.url;
  });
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
      role="tablist"
      data-testid="solir-workspace-tab-strip"
      className="solir-thin-scroll flex h-[44px] shrink-0 items-center gap-1 overflow-x-auto border-b border-border/75 bg-card px-2.5"
    >
      {workspaceTabs.map((tab) => (
        <WorkspaceTabPill
          key={tab.id}
          tab={tab}
          label={resolveTabLabel(tab, activeBrowserTitle, t)}
          isActive={activeWorkspaceTabId === tab.id}
          isDetached={detachedTabIds.includes(tab.id)}
          isDragging={draggedTabId === tab.id}
          isDropTarget={dropTargetTabId === tab.id && draggedTabId !== tab.id}
          onDragStartTab={setDraggedTabId}
          onDragOverTab={setDropTargetTabId}
          onDropTab={handleDropTab}
          onDragEndTab={clearDrag}
          onKeyboardReorder={handleKeyboardReorder}
        />
      ))}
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
