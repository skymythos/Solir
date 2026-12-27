import { useCallback, useMemo } from "react";
import { ListFilter, Loader2 } from "lucide-react";
import type { StaveState } from "@solir/stave";
import type { WorkspaceFileNode } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useSlice, useDispatch, useStaveGraph } from "../../primitives/StaveContext";
import { ToolMenu, ToolItem } from "../ui/ToolChrome";
import { cn } from "../../lib/utils";

const maximumRevealDepth = 32;

type Catalog = NonNullable<StaveState["fileCatalog"]>;
type Query = { filter?: string; directory?: string };
function pageFor(catalog: Catalog, filter: string) {
  if (!filter) return catalog.folders.get("");
  if (catalog.search?.filter === filter) return catalog.search;
}
function listing(files: StaveState["files"], catalog?: Catalog, filter = "") {
  if (!catalog?.truncated) return files;
  const page = pageFor(catalog, filter);
  if (page?.status !== "ready") return files;
  if (filter) return page.files;
  const result: WorkspaceFileNode[] = [];
  for (const folder of catalog.folders.values()) result.push(...folder.files);
  return result;
}

type ListingState = {
  status: NonNullable<ReturnType<typeof pageFor>>["status"] | "queued" | "partial";
  directory?: string;
};

function readState(catalog: Catalog | undefined, filter: string): ListingState | undefined {
  if (!catalog) return;
  if (catalog.status !== "ready") return { status: catalog.status };
  if (!catalog.truncated) return;
  const page = pageFor(catalog, filter);
  if (!page) return { status: "queued" };
  if (page.status !== "ready") return { status: page.status };
  if (page.truncated) return { status: "partial" };
  if (filter) return;
  return folderState(catalog);
}

function folderState(catalog: Catalog): ListingState | undefined {
  for (const [directory, folder] of catalog.folders) {
    if (folder.status === "failed") return { status: "failed", directory };
    if (folder.truncated) return { status: "partial" };
  }
}

export function useTreeListing(changedOnly: boolean, term: string) {
  const all = useSlice((s) => s.files);
  const catalog = useSlice((s) => (!changedOnly && s.fileCatalog) || undefined);
  const dispatch = useDispatch();
  const { scheduler } = useStaveGraph();
  const filter = term.trim();
  const files = useMemo(() => listing(all, catalog, filter), [all, catalog, filter]);
  let folders: Catalog["folders"] | undefined;
  if (!filter && catalog?.folders.get("")?.status === "ready") folders = catalog.folders;
  const state = readState(catalog, filter);
  const read = useCallback(
    (query: Query) => void dispatch({ kind: "files.browse", ...query }),
    [dispatch]
  );
  const pending = state?.status === "queued";
  const request = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !pending) return;
      if (!filter) return read({ directory: "" });
      const timer = scheduler.schedule("fileTreeFilter", () => read({ filter }));
      return () => timer.cancel();
    },
    [pending, read, scheduler, filter]
  );
  function retry() {
    if (catalog?.status === "failed") return read({});
    if (filter) return read({ filter });
    read({ directory: state?.directory ?? "" });
  }
  function toggle(path: string) {
    if (!folders) return false;
    const page = folders.get(path);
    if (page?.status === "ready") return false;
    if (page?.status !== "loading") read({ directory: path });
    return true;
  }
  function reveal(path: string) {
    if (changedOnly || !catalog?.truncated) return;
    read({ directory: "" });
    const parts = path.split("/");
    for (let n = 1; n < Math.min(maximumRevealDepth, parts.length); n++)
      read({ directory: parts.slice(0, n).join("/") });
  }
  return { files, folders, request, status: state?.status, retry, toggle, reveal };
}

export function TreeReadStatus({ data }: { data: ReturnType<typeof useTreeListing> }) {
  const { t } = useI18n();
  const { status } = data;
  return (
    <div ref={data.request} className="shrink-0 text-xs text-muted-foreground">
      {status === "failed" && (
        <button
          type="button"
          className="mx-2 mb-1 cursor-pointer rounded p-1 text-left hover:bg-secondary hover:text-foreground"
          onClick={data.retry}
        >
          {t("tree.retry")}
        </button>
      )}
      {status === "unsupported" && <p className="px-3 pb-2">{t("tree.cached")}</p>}
      {status === "partial" && <output className="block px-3 pb-2">{t("tree.narrow")}</output>}
      {(status === "loading" || status === "queued") && (
        <output className="flex items-center gap-2 px-3 pb-2">
          <Loader2 className="size-3 animate-spin" />
          {t("tool.searching")}
        </output>
      )}
    </div>
  );
}

export function GeneratedFilter({ active, run }: { active: boolean; run: () => void }) {
  const { t } = useI18n();
  return (
    <ToolMenu
      label={t("tree.filters")}
      icon={
        <ListFilter
          className={cn(active && "rounded-sm bg-secondary text-foreground ring-4 ring-secondary")}
        />
      }
    >
      <ToolItem checked={active} run={run}>
        {t("tree.generated")}
      </ToolItem>
    </ToolMenu>
  );
}
