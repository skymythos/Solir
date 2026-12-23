import { useCallback, useState, type ComponentProps, type ReactNode } from "react";
import { Check, ChevronRight, ChevronsRight, Folder, Globe } from "lucide-react";
import type { Bookmark } from "@solir/stave";
import { useI18n } from "../../i18n";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "../ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "../ui/dropdown-menu";
import { ToolButton, ToolItem } from "./ToolChrome";
import { useTabMenu } from "./useTabMenu";
import type { BrowserSurface } from "./useBrowserSurface";
import { dropProps, rowProps, launch } from "./bookmarkActions";

type EntryProps = { m: BrowserSurface; entry: Bookmark };
type MenuProps = { m: BrowserSurface; items: readonly Bookmark[] };
const panel =
  "solir-thin-scroll max-h-[min(75vh,var(--radix-dropdown-menu-content-available-height))] max-w-64 overflow-y-auto";
const button =
  "flex h-6 max-w-40 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 hover:bg-secondary hover:text-foreground data-[state=open]:bg-secondary";

function EntryLabel({ entry }: { entry: Bookmark }) {
  return (
    <>
      {entry.url && <Globe className="size-3.5 shrink-0" />}
      {!entry.url && <Folder className="size-3.5 shrink-0" />}
      <span className="truncate">{entry.name}</span>
    </>
  );
}
function EntryActions({ m, entry }: { m: BrowserSurface; entry?: Bookmark }) {
  const { t } = useI18n();
  const menu = useTabMenu();
  let parent = entry?.id ?? "";
  let title = t("page.editFolder");
  if (entry?.url) {
    parent = entry.parent;
    title = t("page.edit");
  }
  const url = entry?.url;
  return (
    <ContextMenuContent {...menu} className="min-w-48">
      {entry && (
        <>
          <ContextMenuItem onSelect={() => launch(m, entry)}>{t("page.open")}</ContextMenuItem>
          {url && (
            <ContextMenuItem onSelect={() => m.open(url, true)}>
              {t("page.openTab")}
            </ContextMenuItem>
          )}
          {url && <ContextMenuItem onSelect={() => m.copy(url)}>{t("page.copy")}</ContextMenuItem>}
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => m.edit(entry)}>{title}</ContextMenuItem>
          <ContextMenuItem onSelect={() => m.remove(entry)}>{t("page.remove")}</ContextMenuItem>
          <ContextMenuSeparator />
        </>
      )}
      <ContextMenuItem onSelect={() => m.create(false, parent)}>{t("page.add")}</ContextMenuItem>
      <ContextMenuItem onSelect={() => m.create(true, parent)}>{t("page.folder")}</ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => m.openFolder(parent)}>{t("page.manager")}</ContextMenuItem>
      <ContextMenuItem onSelect={() => m.apply({ action: "bar", enabled: false })}>
        {t("page.showBar")}
        <Check className="ms-auto size-3.5" />
      </ContextMenuItem>
    </ContextMenuContent>
  );
}
function WithActions({ m, entry, children }: EntryProps & { children: ReactNode }) {
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <EntryActions m={m} entry={entry} />
    </ContextMenu>
  );
}
function childrenOf(m: BrowserSurface, id: string) {
  return m.library.entries.filter((item) => item.parent === id);
}
function FolderItems({ m, items }: MenuProps) {
  const { t } = useI18n();
  if (!items.length) return <DropdownMenuItem disabled>{t("page.empty")}</DropdownMenuItem>;
  return items.map((entry) => <FolderEntry key={entry.id} m={m} entry={entry} />);
}
function FolderEntry({ m, entry }: EntryProps) {
  if (entry.url)
    return (
      <WithActions m={m} entry={entry}>
        <DropdownMenuItem
          title={entry.url}
          {...rowProps(m, entry)}
          onClick={(event) => launch(m, entry, event.metaKey || event.ctrlKey)}
          onAuxClick={(event) => {
            if (event.button === 1) launch(m, entry, true);
          }}
        >
          <EntryLabel entry={entry} />
        </DropdownMenuItem>
      </WithActions>
    );
  return (
    <DropdownMenuSub>
      <WithActions m={m} entry={entry}>
        <DropdownMenuSubTrigger {...rowProps(m, entry)}>
          <EntryLabel entry={entry} />
          <ChevronRight className="ms-auto size-3.5" />
        </DropdownMenuSubTrigger>
      </WithActions>
      <DropdownMenuSubContent className={panel} sideOffset={4}>
        <FolderItems m={m} items={childrenOf(m, entry.id)} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function DraggableFolderButton(props: ComponentProps<"button">) {
  return <button {...props} type="button" onPointerDown={undefined} />;
}

function BarEntry({ m, entry, hidden }: EntryProps & { hidden: boolean }) {
  const menu = useTabMenu();
  const [open, setOpen] = useState(false);
  const style = { visibility: (hidden && ("hidden" as const)) || undefined };
  if (entry.url)
    return (
      <WithActions m={m} entry={entry}>
        <button
          className={button}
          type="button"
          style={style}
          title={entry.url}
          {...rowProps(m, entry)}
          onClick={(event) => launch(m, entry, event.metaKey || event.ctrlKey)}
          onAuxClick={(event) => {
            if (event.button === 1) launch(m, entry, true);
          }}
        >
          <EntryLabel entry={entry} />
        </button>
      </WithActions>
    );
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <WithActions m={m} entry={entry}>
        <DropdownMenuTrigger asChild>
          <DraggableFolderButton
            className={button}
            style={style}
            {...rowProps(m, entry)}
            onClick={() => setOpen(!open)}
          >
            <EntryLabel entry={entry} />
          </DraggableFolderButton>
        </DropdownMenuTrigger>
      </WithActions>
      <DropdownMenuContent {...menu} align="start" className={panel}>
        <FolderItems m={m} items={childrenOf(m, entry.id)} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
function Overflow({ m, items }: MenuProps) {
  const { t } = useI18n();
  const menu = useTabMenu();
  if (!items.length)
    return (
      <ToolButton label={t("page.manager")} className="size-6" onClick={() => m.openFolder()}>
        <ChevronRight />
      </ToolButton>
    );
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <ToolButton className="size-6" label={t("page.moreBookmarks")}>
          <ChevronsRight />
        </ToolButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent {...menu} align="end" className={panel}>
        <FolderItems m={m} items={items} />
        <DropdownMenuSeparator />
        <ToolItem run={() => m.openFolder()}>{t("page.manager")}</ToolItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function useOverflow(entries: readonly Bookmark[]) {
  const [visible, show] = useState(entries.length);
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || typeof ResizeObserver === "undefined") return;
      function measure() {
        if (!node) return;
        const rect = node.getBoundingClientRect();
        const count = Array.from(node.children).findIndex((child) => {
          const frame = child.getBoundingClientRect();
          return frame.right > rect.right + 0.5 || frame.left < rect.left - 0.5;
        });
        if (count < 0) return show(entries.length);
        show(count);
      }
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      for (const child of node.children) observer.observe(child);
      measure();
      return () => observer.disconnect();
    },
    [entries]
  );
  return { ref, visible };
}
export function BookmarkBar({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const { ref, visible } = useOverflow(m.library.entries);
  if (!m.library.bar) return null;
  const root = childrenOf(m, "");
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>
        <div
          className="flex h-8 shrink-0 items-center gap-1 border-b border-border px-2 text-xs text-muted-foreground"
          role="toolbar"
          aria-label={t("page.bookmarkBar")}
        >
          <div
            ref={ref}
            className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-clip"
            {...dropProps(m, "")}
          >
            {!root.length && (
              <button
                className="cursor-pointer px-2 hover:text-foreground"
                type="button"
                onClick={m.favorite}
              >
                {t("page.bookmark")}
              </button>
            )}
            {root.map((entry, i) => (
              <BarEntry key={entry.id} m={m} entry={entry} hidden={i >= visible} />
            ))}
          </div>
          <Overflow m={m} items={root.slice(visible)} />
        </div>
      </ContextMenuTrigger>
      <EntryActions m={m} />
    </ContextMenu>
  );
}
