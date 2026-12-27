import { TreeActions } from "./TreeActions";
import { TreeRow } from "./TreeRow";
import { GeneratedFilter, TreeReadStatus, useTreeListing } from "./useTreeListing";
import { TreeFrame } from "./TreeFrame";
import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDownToLine,
  ChevronsDownUp,
  ChevronsUpDown,
  FolderSearch,
  Search,
  X,
} from "lucide-react";
import type { DiffFileSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useSlice } from "../../primitives/StaveContext";
import { ToolButton, toggleEntry, useToolView } from "../ui/ToolChrome";
import { moveRow, treeEntries, visibleEntries, type TreeEntry } from "./treeEntries";

interface TreeProps {
  readonly path?: string | null;
  readonly diffs: readonly DiffFileSummary[];
  readonly changes?: boolean;
  readonly searchFiles?: (text: string) => void;
  readonly onSelect: (path: string, review: boolean) => void;
  readonly children?: ReactNode;
}

function closedFolders(
  entries: readonly TreeEntry[],
  folded: readonly string[] | undefined,
  folders: ReturnType<typeof useTreeListing>["folders"]
) {
  const closed = new Set(folded);
  if (!folders) return closed;
  for (const entry of entries) {
    if (entry.folder && folders.get(entry.path)?.status !== "ready") closed.add(entry.path);
  }
  return closed;
}

function useTreeRows(props: TreeProps) {
  const { options, adjust } = useToolView();
  const frame = useRef<HTMLElement | null>(null);
  const { treeFilter = "", folded, treeWidth, changedOnly = Boolean(props.changes) } = options;
  const notes = useSlice(
    (s) => (s.activeProjectId && s.reviewNotesByProjectId[s.activeProjectId]) || undefined
  );
  const comments = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of notes ?? []) counts.set(note.filePath, (counts.get(note.filePath) ?? 0) + 1);
    return counts;
  }, [notes]);
  const data = useTreeListing(changedOnly, treeFilter);
  const generated = changedOnly && props.diffs.some((d) => d.generated);
  const hideGenerated = generated && !!options.hideGenerated;
  const diffs = useMemo(() => {
    if (!hideGenerated) return props.diffs;
    return props.diffs.filter((d) => !d.generated);
  }, [hideGenerated, props.diffs]);
  const entries = useMemo(
    () => treeEntries(data.files, diffs, changedOnly, treeFilter),
    [data.files, diffs, changedOnly, treeFilter]
  );
  const closed = closedFolders(entries, folded, data.folders);
  const displayed = visibleEntries(entries, [...closed]);
  const viewed = new Set(options.viewed);
  function select(item: TreeEntry) {
    if (item.folder) {
      if (data.toggle(item.path))
        return adjust({ folded: folded?.filter((path) => path !== item.path) ?? [] });
      return adjust({ folded: toggleEntry(folded, item.path) });
    }
    if (frame.current && getComputedStyle(frame.current).position === "absolute")
      adjust({ tree: false });
    props.onSelect(item.path, Boolean(props.changes && item.change));
  }
  function filter(value: string) {
    adjust({ treeFilter: value, folded: [] });
  }
  function foldAll() {
    if (folded?.length) return adjust({ folded: [] });
    adjust({ folded: entries.filter((item) => item.folder).map((item) => item.path) });
  }
  return {
    frame,
    comments,
    data,
    generated,
    hideGenerated,
    canExpand: !!folded?.length,
    displayed,
    viewed,
    closed,
    adjust,
    select,
    filter,
    foldAll,
    treeFilter,
    treeWidth,
    changedOnly,
  };
}

export function WorkspaceTree(props: TreeProps) {
  const { t } = useI18n();
  const tree = useTreeRows(props);
  const [locate, requestLocate] = useState(false);
  function reveal() {
    if (props.path && !props.changes) tree.data.reveal(props.path);
    tree.adjust({
      treeFilter: "",
      folded: [],
      hideGenerated: false,
      changedOnly: Boolean(props.changes),
    });
    requestLocate(true);
  }
  let foldLabel = t("tool.collapse");
  let Fold = ChevronsDownUp;
  if (tree.canExpand) {
    foldLabel = t("tool.expand");
    Fold = ChevronsUpDown;
  }
  return (
    <TreeFrame frame={tree.frame} width={tree.treeWidth} adjust={tree.adjust}>
      <div className="flex h-10 shrink-0 items-center gap-1 px-2">
        <select
          value={String(tree.changedOnly)}
          className="min-w-0 flex-1 cursor-pointer truncate bg-transparent text-xs font-medium outline-ring"
          aria-label={t("files.explorerTitle")}
          onChange={(e) => tree.adjust({ changedOnly: e.target.value === "true", folded: [] })}
        >
          <option value="false">{t("tool.allFiles")}</option>
          <option value="true">{t("tool.changedFiles")}</option>
        </select>
        {tree.generated && (
          <GeneratedFilter
            active={tree.hideGenerated}
            run={() => tree.adjust({ hideGenerated: !tree.hideGenerated })}
          />
        )}
        {props.path && (
          <ToolButton label={t("tool.reveal")} onClick={reveal}>
            <ArrowDownToLine />
          </ToolButton>
        )}
        <ToolButton label={foldLabel} onClick={tree.foldAll}>
          <Fold />
        </ToolButton>
      </div>
      <TreeFilter tree={tree} searchFiles={props.searchFiles} />
      <TreeReadStatus data={tree.data} />
      <TreeActions entries={tree.displayed} review={props.changes} select={tree.select}>
        <div
          className="solir-thin-scroll min-h-0 flex-1 overflow-auto px-1 pb-3"
          onKeyDownCapture={(e) => {
            if (e.key === "Escape") return tree.adjust({ tree: false });
            moveRow(e);
          }}
          ref={(node) => {
            if (!node || !locate) return;
            const row = node.querySelector<HTMLButtonElement>('[aria-current="true"]');
            row?.scrollIntoView?.({ block: "center" });
            row?.focus();
            if (row) requestLocate(false);
          }}
        >
          {!tree.displayed.length && !tree.data.status && (
            <p className="px-2 py-5 text-center text-xs text-muted-foreground">
              {t("tool.noFiles")}
            </p>
          )}
          {tree.displayed.map((item) => (
            <TreeRow
              key={item.path}
              item={item}
              selected={props.path === item.path}
              viewed={tree.viewed.has(item.path)}
              folded={tree.closed.has(item.path)}
              comments={tree.comments.get(item.path)}
              pending={tree.data.folders?.get(item.path)?.status === "loading"}
              run={() => tree.select(item)}
            />
          ))}
        </div>
      </TreeActions>
      {props.children}
    </TreeFrame>
  );
}

function TreeFilter({
  tree,
  searchFiles,
}: {
  tree: ReturnType<typeof useTreeRows>;
  searchFiles?: TreeProps["searchFiles"];
}) {
  const { t } = useI18n();
  return (
    <div className="mx-2 mb-1.5 flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-foreground/[0.055] px-2 text-muted-foreground focus-within:ring-1 focus-within:ring-ring">
      <Search className="size-3.5 shrink-0" />
      <input
        type="text"
        className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none"
        aria-label={t("tool.filter")}
        placeholder={t("tool.filter") + "…"}
        value={tree.treeFilter}
        onChange={(e) => tree.filter(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.stopPropagation();
            if (tree.treeFilter) return tree.filter("");
            return tree.adjust({ tree: false });
          }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            tree.frame.current?.querySelector<HTMLButtonElement>("[data-tree-path]")?.focus();
            return;
          }
          const first = tree.displayed.find((item) => !item.folder);
          if (e.key === "Enter" && first) tree.select(first);
        }}
      />
      {tree.treeFilter && (
        <ToolButton
          label={t("tool.clearFilter")}
          className="size-5"
          onClick={() => tree.filter("")}
        >
          <X />
        </ToolButton>
      )}
      {searchFiles && (
        <ToolButton
          label={t("contentSearch.title")}
          className="size-5"
          onClick={() => searchFiles(tree.treeFilter)}
        >
          <FolderSearch />
        </ToolButton>
      )}
    </div>
  );
}
