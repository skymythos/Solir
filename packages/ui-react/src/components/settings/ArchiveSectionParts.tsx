import { Trash2 } from "lucide-react";
import { useI18n, type TranslateFn } from "../../i18n";
import { Button } from "../ui/button";

export type ArchiveFilter = "all" | "projects" | "chats";

function resolveFilterButtonVariant(active: boolean): "default" | "outline" {
  if (active) return "default";
  return "outline";
}

function resolveSelectAllLabel(t: TranslateFn, allSelected: boolean): string {
  if (allSelected) return t("settings.archiveDeselectAll");
  return t("settings.archiveSelectAll");
}

export function ArchiveFilterBar({
  filter,
  setFilter,
  projCount,
  sessCount,
}: {
  readonly filter: ArchiveFilter;
  readonly setFilter: (next: ArchiveFilter) => void;
  readonly projCount: number;
  readonly sessCount: number;
}) {
  const { t } = useI18n();
  const options: ReadonlyArray<{ id: ArchiveFilter; label: string }> = [
    { id: "all", label: `${t("settings.archiveAll")} (${projCount + sessCount})` },
    { id: "projects", label: `${t("settings.archiveProjects")} (${projCount})` },
    { id: "chats", label: `${t("settings.archiveChats")} (${sessCount})` },
  ];
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((opt) => (
        <Button
          key={opt.id}
          type="button"
          size="sm"
          variant={resolveFilterButtonVariant(filter === opt.id)}
          onClick={() => setFilter(opt.id)}
        >
          {opt.label}
        </Button>
      ))}
    </div>
  );
}

export function ArchiveChatsToolbar({
  totalCount,
  selectedCount,
  onToggleSelectAll,
  onRequestClearAll,
  onRequestDeleteSelected,
}: {
  readonly totalCount: number;
  readonly selectedCount: number;
  readonly onToggleSelectAll: () => void;
  readonly onRequestClearAll: () => void;
  readonly onRequestDeleteSelected: () => void;
}) {
  const { t } = useI18n();
  const allSelected = totalCount > 0 && selectedCount === totalCount;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Button type="button" size="sm" variant="ghost" onClick={onToggleSelectAll}>
        {resolveSelectAllLabel(t, allSelected)}
      </Button>
      {selectedCount > 0 && (
        <Button type="button" size="sm" variant="destructive" onClick={onRequestDeleteSelected}>
          <Trash2 className="mr-1 size-3.5" />
          {t("settings.archiveDeleteSelected", { count: selectedCount })}
        </Button>
      )}
      {selectedCount === 0 && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onRequestClearAll}
          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
        >
          <Trash2 className="mr-1 size-3.5" />
          {t("settings.archiveClearAllChats")}
        </Button>
      )}
    </div>
  );
}
