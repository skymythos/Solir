import {
  ChevronRight,
  Check,
  File,
  FileCode,
  Folder,
  FolderOpen,
  MessageSquareText,
  Loader2,
} from "lucide-react";
import { cn } from "../../lib/utils";
import { useI18n } from "../../i18n";
import type { TreeEntry } from "./treeEntries";

const maximumIndentDepth = 6;

export function TreeRow({
  item,
  selected,
  viewed,
  folded,
  pending,
  comments,
  run,
}: {
  item: TreeEntry;
  selected: boolean;
  viewed: boolean;
  folded: boolean;
  run: () => void;
  pending?: boolean;
  comments?: number;
}) {
  const { t } = useI18n();
  const { path, name, depth, change, folder } = item;

  let expanded: boolean | undefined;
  if (folder) expanded = !folded;
  return (
    <button
      type="button"
      title={path}
      aria-label={path}
      aria-expanded={expanded}
      data-tree-path={path}
      data-tree-depth={depth}
      aria-busy={pending}
      aria-current={selected}
      data-testid={`solir-file-row-${path}`}
      onClick={run}
      className="flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md pe-2 text-left text-xs text-foreground/90 hover:bg-foreground/5 focus-visible:outline-ring aria-current:bg-foreground/[0.08] aria-current:font-medium"
      style={{
        paddingLeft: 6 + Math.min(maximumIndentDepth, depth) * 12,
        contentVisibility: "auto",
      }}
    >
      <span className="flex w-2 shrink-0 items-center">
        {pending && <Loader2 className="size-3 shrink-0 animate-spin" />}
        {folder && !pending && (
          <ChevronRight
            className={cn("size-3 shrink-0 text-muted-foreground", !folded && "rotate-90")}
          />
        )}
      </span>
      <TreeIcon item={item} folded={folded} />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {!!comments && (
        <span
          className="flex items-center gap-0.5 text-[10px] text-muted-foreground"
          title={t("tree.notes", { count: comments })}
        >
          <MessageSquareText className="size-3" />
          {comments}
        </span>
      )}
      {viewed && <Check className="size-3 shrink-0 text-muted-foreground" />}
      {change && (
        <span className="shrink-0 font-mono text-[10px] tabular-nums">
          <span className="text-emerald-600 dark:text-emerald-400">+{change.added}</span>{" "}
          <span className="text-red-500">−{change.deleted}</span>
        </span>
      )}
    </button>
  );
}

function TreeIcon({ item, folded }: { item: TreeEntry; folded: boolean }) {
  const className = "size-3.5 shrink-0 text-muted-foreground";
  if (folded) return <Folder className={className} />;
  if (item.folder) return <FolderOpen className={className} />;
  if (/\.(tsx?|jsx?|py|go|rs|css|html|swift|java)$/.test(item.name))
    return <FileCode className={className} />;
  return <File className={className} />;
}
