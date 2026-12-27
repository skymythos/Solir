import { MessageSquare } from "lucide-react";
import { useI18n } from "../../i18n";
import type { ThreadViewProps } from "./threadViewProps";
import type { ProjectOverviewViewMode } from "../../lib/projectSessions";
import { useDispatch } from "../../primitives/StaveContext";
import { ProjectThreadDetailDrawer } from "./ProjectThreadDetailDrawer";
import { ProjectThreadsGroupedList } from "./ProjectThreadsGroupedList";
import { ProjectThreadsKanbanBoard } from "./ProjectThreadsKanbanBoard";
import type { EnrichedThreadItem, ThreadFilterCategory } from "../../lib/threadOverviewModel";

function stepSelectionIndex(
  items: readonly EnrichedThreadItem[],
  currentIndex: number,
  delta: number
): string | null {
  if (items.length === 0) return null;
  const nextIndex = (currentIndex + delta + items.length) % items.length;
  return items[nextIndex]?.session.id ?? null;
}

function ThreadResults({
  viewMode,
  totalCount,
  ...view
}: ThreadViewProps & {
  readonly totalCount: number;
  readonly viewMode: ProjectOverviewViewMode;
}) {
  const { t } = useI18n();
  if (totalCount === 0 && view.activeFilter !== "archived") {
    return (
      <div className="p-6">
        <div className="mx-auto max-w-lg rounded-2xl border border-dashed border-border bg-card/55 p-8 text-center">
          <MessageSquare className="mx-auto mb-2 size-5 text-muted-foreground" />
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("projectTabs.emptyThreads")}
          </p>
        </div>
      </div>
    );
  }

  if (viewMode === "kanban") return <ProjectThreadsKanbanBoard {...view} />;
  return <ProjectThreadsGroupedList {...view} />;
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
    void dispatch({ kind: "session.select", sessionId });
  };

  const handleReviewApproval = (approvalId: string) => {
    void dispatch({ kind: "approval.openModal", approvalId });
  };

  const handleStop = (sessionId: string) => {
    void dispatch({ kind: "session.stop", sessionId });
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <ThreadResults
          viewMode={viewMode}
          items={items}
          totalCount={totalCount}
          activeFilter={activeFilter}
          selectedId={selectedId}
          onSelect={onSelect}
          onOpen={handleOpen}
          onReviewApproval={handleReviewApproval}
        />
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
        />
      )}
    </div>
  );
}
