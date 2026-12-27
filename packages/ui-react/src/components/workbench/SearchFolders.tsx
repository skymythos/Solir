import { useMemo, useState, type KeyboardEvent } from "react";
import { ArrowLeft, Check, FolderClosed } from "lucide-react";
import { useI18n } from "../../i18n";
import { useSlice } from "../../primitives/StaveContext";
import { ToolButton } from "../ui/ToolChrome";
import { TreeReadStatus, useTreeListing } from "./useTreeListing";
import type { SearchForm } from "./useProjectSearch";
import { treeEntries } from "./treeEntries";

function focusFolder(button: HTMLButtonElement | null) {
  button?.focus();
}
function folderKeys(event: KeyboardEvent, back: () => void) {
  if (event.nativeEvent.isComposing) return;
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    return back();
  }
  if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
  const rows = [
    ...(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button") ?? []),
  ];
  let delta = 1;
  if (event.key === "ArrowUp") delta = -1;
  const index = rows.findIndex((el) => el === event.target);
  event.preventDefault();
  rows[(index + delta + rows.length) % rows.length]?.focus();
}

export function SearchFolders({ form }: { form: SearchForm }) {
  const { t } = useI18n();
  const [here, set] = useState(form.criteria.directory);
  const data = useTreeListing(false, "");
  const all = useSlice((s) => s.diffs);
  const folders = useMemo(
    () => treeEntries(data.files, all, false, "").filter((row) => row.folder),
    [data.files, all]
  );
  const children = folders.filter((row) => row.path.split("/").slice(0, -1).join("/") === here);
  function back() {
    if (here) return set(here.split("/").slice(0, -1).join("/"));
    form.chooseFolder(false);
  }
  function choose(path: string) {
    form.change({ directory: path });
    form.chooseFolder(false);
  }
  const loading = data.folders?.get(here)?.status === "loading";
  return (
    <div className="flex min-h-0 flex-col gap-1 pb-1.5">
      <div className="flex h-13 shrink-0 items-center gap-2 border-b border-border px-3">
        <ToolButton label={t("contentSearch.back")} onClick={back}>
          <ArrowLeft />
        </ToolButton>
        <span className="truncate text-sm font-medium" title={here}>
          {here || t("contentSearch.chooseFolder")}
        </span>
      </div>
      <section
        aria-label={t("contentSearch.folders")}
        className="solir-thin-scroll min-h-24 overflow-y-auto px-1.5 text-sm"
      >
        <button
          key={here}
          onKeyDown={(e) => folderKeys(e, back)}
          ref={focusFolder}
          type="button"
          className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg px-2 hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
          onClick={() => choose(here)}
        >
          <Check className="size-4 shrink-0" />
          <span className="truncate">
            {(here && t("contentSearch.in", { folder: here })) || t("contentSearch.entire")}
          </span>
        </button>
        <TreeReadStatus data={data} />
        {loading && (
          <output className="px-2 text-xs text-muted-foreground">
            {t("contentSearch.loading")}
          </output>
        )}
        {children.map((folder) => (
          <button
            type="button"
            key={folder.path}
            onKeyDown={(e) => folderKeys(e, back)}
            title={folder.path}
            className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg px-2 hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
            onClick={() => {
              data.toggle(folder.path);
              set(folder.path);
            }}
          >
            <FolderClosed className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{folder.name}</span>
          </button>
        ))}
      </section>
    </div>
  );
}
