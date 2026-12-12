import { FolderGit2, MessageSquare, RotateCcw, Trash2 } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

function archivedSessionRowClass(selected: boolean): string {
  if (selected) {
    return "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/50 bg-primary/5 px-3.5 py-2.5";
  }
  return "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/80 bg-background/55 px-3.5 py-2.5";
}

export function ArchivedProjectRow({
  proj,
  onOpen,
  onRestore,
  onDelete,
}: {
  readonly proj: WorkspaceProject;
  readonly onOpen: () => void;
  readonly onRestore: () => void;
  readonly onDelete: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/80 bg-background/55 px-3.5 py-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium text-foreground">{proj.name}</span>
            <Badge variant="default" className="font-mono text-[10px]">
              {proj.branch}
            </Badge>
          </div>
          <div className="truncate font-mono text-[11px] text-muted-foreground">{proj.dir}</div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button type="button" size="sm" variant="outline" onClick={onOpen}>
          {t("settings.archiveOpen")}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onRestore}>
          <RotateCcw className="mr-1 size-3" />
          {t("settings.archiveRestore")}
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t("settings.archiveDelete")}
          onClick={onDelete}
          className="text-muted-foreground hover:text-destructive"
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

export function ArchivedSessionRow({
  sess,
  selected,
  onToggleSelect,
  onOpen,
  onRestore,
  onDelete,
}: {
  readonly sess: SessionSummary;
  readonly selected: boolean;
  readonly onToggleSelect: () => void;
  readonly onOpen: () => void;
  readonly onRestore: () => void;
  readonly onDelete: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className={archivedSessionRowClass(selected)}>
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggleSelect}
          aria-label={t("settings.archiveSelectChat", { title: sess.title })}
          className="size-3.5 shrink-0 cursor-pointer rounded border-border accent-primary"
        />
        <MessageSquare className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium text-foreground">{sess.title}</span>
            <Badge variant="default" className="font-mono text-[10px]">
              {sess.cli}
            </Badge>
          </div>
          <div className="font-mono text-[11px] text-muted-foreground">{sess.updatedAt}</div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button type="button" size="sm" variant="outline" onClick={onOpen}>
          {t("settings.archiveOpen")}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onRestore}>
          <RotateCcw className="mr-1 size-3" />
          {t("settings.archiveRestore")}
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t("settings.archiveDelete")}
          onClick={onDelete}
          className="text-muted-foreground hover:text-destructive"
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
