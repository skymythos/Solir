import { useState, type ReactNode } from "react";
import {
  ArrowDownToLine,
  ChevronRight,
  Copy,
  FileCode,
  FolderOpen,
  GitCompare,
  MessageSquarePlus,
  RefreshCw,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "../ui/context-menu";
import { useFileActions } from "./useFileActions";
import type { TreeEntry } from "./treeEntries";

export function HostTargets({ open }: { open: (app?: string) => void }) {
  const apps = useSlice((s) => s.hostApps);
  const { t } = useI18n();
  const dispatch = useDispatch();
  const detect = () => void dispatch({ kind: "tools.detectHostApps" });
  const installed = apps.filter((item) => item.installed && item.id !== "finder");
  return (
    <>
      <ContextMenuItem onSelect={() => open("finder")}>
        <FolderOpen />
        {t("hostApps.openInFinder")}
      </ContextMenuItem>
      <ContextMenuSub
        onOpenChange={(visible) => {
          if (visible && !apps.length) detect();
        }}
      >
        <ContextMenuSubTrigger className="text-xs">
          <FileCode className="size-3.5" />
          {t("hostApps.openIn")}
          <ChevronRight className="ms-auto size-3.5" />
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="max-h-[70vh] overflow-y-auto [&_[role=menuitem]]:text-xs">
          {installed.map((app) => (
            <ContextMenuItem key={app.id} onSelect={() => open(app.id)}>
              {app.name}
            </ContextMenuItem>
          ))}
          {!!installed.length && <ContextMenuSeparator />}
          <ContextMenuItem onSelect={detect}>
            <RefreshCw className="size-3.5" />
            {t("hostApps.refreshApps")}
          </ContextMenuItem>
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuSeparator />
    </>
  );
}

function FileItems({
  item,
  review,
  select,
}: {
  item: TreeEntry;
  review: boolean;
  select: () => void;
}) {
  const { t } = useI18n();
  const file = useFileActions(item.path);
  const showDiff = () => {
    if (review) return select();
    file.showDiff();
  };
  return (
    <ContextMenuContent className="min-w-48 [&_[role=menuitem]]:text-xs [&_svg]:size-3.5 [&_svg]:shrink-0">
      {!item.folder && (
        <ContextMenuItem onSelect={file.openFile}>
          <FileCode />
          {t("review.openFile")}
        </ContextMenuItem>
      )}
      {item.change && (
        <ContextMenuItem onSelect={showDiff}>
          <GitCompare />
          {t("viewer.revealChanges")}
        </ContextMenuItem>
      )}
      {file.canOpen && <HostTargets open={file.open} />}
      {!item.folder && file.canExport && (
        <ContextMenuItem onSelect={file.saveCopy} disabled={file.copying}>
          <ArrowDownToLine />
          {t("tree.saveAs")}
        </ContextMenuItem>
      )}
      <ContextMenuItem onSelect={() => file.copy(item.path)}>
        <Copy />
        {t("viewer.relative")}
      </ContextMenuItem>
      {file.absolute !== item.path && (
        <ContextMenuItem onSelect={() => file.copy(file.absolute)}>
          <Copy />
          {t("viewer.absolute")}
        </ContextMenuItem>
      )}
      <ContextMenuItem onSelect={file.add}>
        <MessageSquarePlus />
        {t("review.addChat")}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

export function TreeActions({
  entries,
  children,
  review,
  select,
}: {
  entries: readonly TreeEntry[];
  children: ReactNode;
  review?: boolean;
  select: (item: TreeEntry) => void;
}) {
  const [selected, setSelected] = useState("");
  const item = entries.find((row) => row.path === selected);
  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (!open) setSelected("");
      }}
    >
      <ContextMenuTrigger
        asChild
        onContextMenu={(event) => {
          if (!(event.target instanceof Element)) return;
          const path = event.target.closest<HTMLElement>("[data-tree-path]")?.dataset.treePath;
          if (!path) return event.preventDefault();
          setSelected(path);
        }}
      >
        {children}
      </ContextMenuTrigger>
      {item && <FileItems item={item} review={!!review} select={() => select(item)} />}
    </ContextMenu>
  );
}
