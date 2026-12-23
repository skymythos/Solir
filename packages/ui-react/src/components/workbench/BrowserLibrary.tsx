import { useState } from "react";
import { ChevronLeft, Folder, FolderPlus, Globe, Plus, Trash2, X } from "lucide-react";
import type { Bookmark, PageLink } from "@solir/stave";
import { useI18n } from "../../i18n";
import { ToolButton, ToolMenu, ToolItem } from "./ToolChrome";
import type { BrowserSurface } from "./useBrowserSurface";

import { dropProps, rowProps, launch } from "./bookmarkActions";
function SavedPage({ m, entry }: { m: BrowserSurface; entry: Bookmark }) {
  const { t } = useI18n();
  const { id, name, url, parent } = entry;
  const group = m.library.entries.filter((item) => item.parent === parent);
  const index = group.indexOf(entry);
  function move(offset: number) {
    const before = group[index + offset]?.id ?? "";
    m.apply({ action: "move", id, before, parent });
  }
  let title = t("page.edit");
  if (!url) title = t("page.editFolder");
  return (
    <div
      className="flex h-12 items-center gap-1 rounded-lg px-1 hover:bg-secondary/70"
      {...rowProps(m, entry)}
    >
      <button
        type="button"
        onClick={(e) => launch(m, entry, e.metaKey || e.ctrlKey)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-2 text-start"
      >
        {url && <Globe className="size-4 shrink-0 text-muted-foreground" />}
        {!url && <Folder className="size-4 shrink-0 text-muted-foreground" />}
        <span className="min-w-0">
          <span className="block truncate text-[13px]">{name}</span>
          {url && <span className="block truncate text-[11px] text-muted-foreground">{url}</span>}
        </span>
      </button>
      <ToolMenu label={name}>
        <ToolItem run={() => launch(m, entry)}>{t("page.open")}</ToolItem>
        {url && <ToolItem run={() => m.open(url, true)}>{t("page.openTab")}</ToolItem>}
        {url && <ToolItem run={() => m.copy(url)}>{t("page.copy")}</ToolItem>}
        <ToolItem run={() => m.edit(entry)}>{title}</ToolItem>
        <ToolItem disabled={!index} run={() => move(-1)}>
          {t("page.moveUp")}
        </ToolItem>
        <ToolItem disabled={index === group.length - 1} run={() => move(2)}>
          {t("page.moveDown")}
        </ToolItem>
        <ToolItem run={() => m.remove(entry)}>{t("page.remove")}</ToolItem>
      </ToolMenu>
    </div>
  );
}

function Visited({ item, m }: { item: PageLink; m: BrowserSurface }) {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg p-2 hover:bg-secondary">
      <Globe className="size-4 shrink-0 text-muted-foreground" />
      <button
        type="button"
        className="min-w-0 flex-1 cursor-pointer text-start"
        onClick={(event) => m.open(item.url, event.metaKey || event.ctrlKey)}
      >
        <span className="block truncate text-[13px]">{item.name}</span>
        <span className="block truncate text-[11px] text-muted-foreground">{item.url}</span>
      </button>
      <ToolButton
        label={t("page.remove")}
        onClick={() => m.apply({ action: "forget", url: item.url })}
      >
        <X />
      </ToolButton>
    </div>
  );
}

function matches(name: string, url: string | null, term: string) {
  return (name + " " + (url ?? "")).toLocaleLowerCase().includes(term);
}

function useEntries(m: BrowserSurface, query: string) {
  const { t } = useI18n();
  const term = query.toLocaleLowerCase().trim();
  const browsing = m.panel === "history";
  const { entries, history } = m.library;
  const folder = entries.find((item) => item.id === m.folder);
  const visible = entries.filter(
    (item) => matches(item.name, item.url, term) && (term || item.parent === m.folder)
  );
  const visits = history.filter((item) => matches(item.name, item.url, term));
  let title = folder?.name ?? t("page.manager"),
    placeholder = t("page.filter"),
    empty = t("page.empty"),
    count = visible.length;
  if (browsing) {
    title = t("page.history");
    placeholder = t("page.filterHistory");
    empty = t("page.emptyHistory");
    count = visits.length;
  }
  if (term) empty = t("tool.miss");
  return { title, placeholder, empty, count, browsing, folder, visible, visits };
}

function focusSearch(node: HTMLInputElement | null) {
  node?.focus({ preventScroll: true });
}

export function BrowserLibrary({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const { title, placeholder, empty, count, browsing, folder, visible, visits } = useEntries(
    m,
    query
  );
  function up() {
    setQuery("");
    m.openFolder(folder?.parent);
  }
  return (
    <section className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col gap-3 p-4 text-xs">
      <div className="flex items-center gap-1">
        {!browsing && folder && (
          <ToolButton label={t("browser.backAria")} onClick={up}>
            <ChevronLeft />
          </ToolButton>
        )}
        <h2 className="me-auto truncate text-sm font-medium">{title}</h2>
        {browsing && (
          <ToolButton
            label={t("page.clearHistory")}
            disabled={!m.library.history.length}
            onClick={() => m.confirm("history")}
          >
            <Trash2 />
          </ToolButton>
        )}
        {!browsing && (
          <>
            <ToolButton label={t("page.add")} onClick={() => m.create(false)}>
              <Plus />
            </ToolButton>
            <ToolButton label={t("page.folder")} onClick={() => m.create(true)}>
              <FolderPlus />
            </ToolButton>
          </>
        )}
        <ToolButton label={t("common.close")} onClick={() => m.panelView(null)}>
          <X />
        </ToolButton>
      </div>
      <input
        ref={focusSearch}
        type="search"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          event.stopPropagation();
          if (query) return setQuery("");
          m.panelView(null);
        }}
        className="h-8 shrink-0 rounded-lg bg-secondary px-3 outline-ring"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-label={placeholder}
        placeholder={placeholder}
      />
      <div className="solir-thin-scroll min-h-0 flex-1 overflow-y-auto" {...dropProps(m, m.folder)}>
        {!count && <p className="pt-16 text-center text-sm text-muted-foreground">{empty}</p>}
        {!browsing && visible.map((item) => <SavedPage key={item.id} entry={item} m={m} />)}
        {browsing && visits.map((item) => <Visited key={item.url} item={item} m={m} />)}
      </div>
    </section>
  );
}
