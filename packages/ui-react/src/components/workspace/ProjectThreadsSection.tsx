import { useDispatch } from "../../primitives/StaveContext";
import { ProjectThreadDetailDrawer } from "./ProjectThreadDetailDrawer";
import { ProjectThreadsGroupedList } from "./ProjectThreadsGroupedList";
import { ProjectThreadsKanbanBoard } from "./ProjectThreadsKanbanBoard";
import { openThreadInProjectTabs, type ProjectOverviewViewMode } from "./projectViewMode";
import type { EnrichedThreadItem, ThreadFilterCategory } from "./threadOverviewModel";

function stepSelectionIndex(
  items: readonly EnrichedThreadItem[],
  currentIndex: number,
  delta: number
): string | null {
  if (items.length === 0) return null;
  const nextIndex = (currentIndex + delta + items.length) % items.length;
  return items[nextIndex]?.session.id ?? null;
}

export function ProjectThreadsSection({
  items,
  totalCount,
  viewMode,
  activeFilter,
  selectedId,
  onSelect,
}: {
  readonly items: readonly EnrichedThreadItem[];
  readonly totalCount: number;
  readonly viewMode: ProjectOverviewViewMode;
  readonly activeFilter: ThreadFilterCategory;
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
}) {
  const dispatch = useDispatch();

  const selectedIndex = items.findIndex((it) => it.session.id === selectedId);
  let selectedItem: EnrichedThreadItem | undefined;
  if (selectedIndex >= 0) {
    selectedItem = items[selectedIndex];
  }

  const handleOpen = (sessionId: string) => {
    openThreadInProjectTabs(sessionId);
    void dispatch({ kind: "session.select", sessionId });
  };

  const handleReviewApproval = (approvalId: string) => {
    void dispatch({ kind: "approval.openModal", approvalId });
  };

  const handleStop = (sessionId: string) => {
    void dispatch({ kind: "session.stop", sessionId });
  };

  const handleMerge = (sessionId: string) => {
    void dispatch({ kind: "session.merge", sessionId, cleanupWorktree: false });
  };

  const handleDelete = (sessionId: string) => {
    if (selectedId === sessionId) {
      onSelect(null);
    }
    void dispatch({ kind: "session.delete", sessionId });
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {viewMode === "kanban" ? (
          <ProjectThreadsKanbanBoard
            items={items}
            totalCount={totalCount}
            activeFilter={activeFilter}
            selectedId={selectedId}
            onSelect={(id) => onSelect(id)}
            onOpen={handleOpen}
            onReviewApproval={handleReviewApproval}
            onMerge={handleMerge}
          />
        ) : (
          <ProjectThreadsGroupedList
            items={items}
            totalCount={totalCount}
            activeFilter={activeFilter}
            selectedId={selectedId}
            onSelect={(id) => onSelect(id)}
            onOpen={handleOpen}
            onReviewApproval={handleReviewApproval}
            onMerge={handleMerge}
            onDelete={handleDelete}
          />
        )}
      </div>

      {selectedItem && (
        <ProjectThreadDetailDrawer
          item={selectedItem}
          index={selectedIndex}
          total={items.length}
          onPrev={() => onSelect(stepSelectionIndex(items, selectedIndex, -1))}
          onNext={() => onSelect(stepSelectionIndex(items, selectedIndex, 1))}
          onClose={() => onSelect(null)}
          onOpen={handleOpen}
          onReviewApproval={handleReviewApproval}
          onStop={handleStop}
          onMerge={handleMerge}
          onDelete={handleDelete}
        />
      )}
    </div>
  );
}
