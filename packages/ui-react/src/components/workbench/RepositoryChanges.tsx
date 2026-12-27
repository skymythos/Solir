import { useCallback, useState } from "react";
import { FolderGit2, RefreshCw, Loader2, ChevronRight } from "lucide-react";
import { currentSources, repositoryReader } from "@solir/stave";
import type { DiffFileSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { ToolBar, ToolButton } from "../ui/ToolChrome";
import { RootPicker } from "./RootPicker";
import { RetryRead } from "./PathBrowser";
import type { Review } from "./useReview";

type Stats = Pick<DiffFileSummary, "path" | "added" | "deleted">;
type Section = { name: string; root: string; files?: readonly Stats[]; error?: boolean };
type Select = Review["changeRepository"];
function RepoGroup({
  entry,
  choose,
  retry,
}: {
  entry: Section;
  choose: Select;
  retry: () => void;
}) {
  const { t } = useI18n();
  return (
    <section className="border-b border-border px-2 py-2 text-xs">
      <button
        type="button"
        onClick={() => choose(entry.root)}
        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-start font-medium hover:bg-accent"
      >
        <FolderGit2 size={15} />
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
        <span className="text-muted-foreground">{entry.files?.length}</span>
        <ChevronRight size={14} />
      </button>
      {entry.error && <RetryRead retry={retry} />}
      {!entry.error && !entry.files && <Loader2 className="m-2 size-4 animate-spin" />}
      {entry.files?.length === 0 && (
        <p className="py-1 ps-8 text-muted-foreground">{t("repo.noChanges")}</p>
      )}
      {entry.files?.map((file) => (
        <button
          type="button"
          key={file.path}
          onClick={() => choose(entry.root, file.path)}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md py-1.5 pe-2 ps-8 text-start hover:bg-accent"
        >
          <span className="min-w-0 flex-1 truncate" title={file.path}>
            {file.path}
          </span>
          <span className="font-mono text-[var(--ok)]">+{file.added}</span>
          <span className="font-mono text-destructive">−{file.deleted}</span>
        </button>
      ))}
    </section>
  );
}

function Groups({ choose, retry }: { choose: Select; retry: () => void }) {
  const graph = useStaveGraph();
  const [sections, update] = useState<Section[]>([]);
  const mount = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      let active = true;
      const roots = currentSources(graph.getState())?.roots ?? [];
      const entries: Section[] = roots.map((r, i) => ({ name: r.name, root: (i && r.key) || "" }));
      update(entries);
      async function read() {
        for (const section of entries) {
          if (!active) return;
          const reader = repositoryReader(graph, section.root);
          const result = await reader.changes().then(
            (files) => ({
              files: files.map(({ path, added, deleted }) => ({ path, added, deleted })),
            }),
            () => ({ error: true })
          );
          if (!active) return;
          update((previous) =>
            previous.map((item) => {
              if (item === section) return { ...item, ...result };
              return item;
            })
          );
        }
      }
      void read();
      return () => {
        active = false;
      };
    },
    [graph]
  );
  return (
    <div ref={mount} className="solir-thin-scroll min-h-0 flex-1 overflow-auto">
      {sections.map((entry) => (
        <RepoGroup key={entry.root} entry={entry} choose={choose} retry={retry} />
      ))}
    </div>
  );
}

export function RepositoryChanges({ choose }: { choose: Select }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const roots = useSlice(currentSources);
  const view = useSlice((s) => s.sessionViewKey);
  const refresh = useCallback(
    () => void dispatch({ kind: "pty.sources", action: "list" }),
    [dispatch]
  );
  const mount = useCallback(
    (node: HTMLDivElement | null) => {
      if (node && !roots) refresh();
    },
    [roots, refresh]
  );
  return (
    <div className="@container flex h-full min-h-0 flex-col" ref={mount}>
      <ToolBar>
        <RootPicker root="all" compare={choose} />
        <span className="flex-1 text-xs text-muted-foreground">{t("review.working")}</span>
        <ToolButton label={t("repo.refresh")} onClick={refresh}>
          <RefreshCw />
        </ToolButton>
      </ToolBar>
      {roots?.status === "failed" && <RetryRead retry={refresh} />}
      {roots?.status === "loading" && <Loader2 className="m-auto size-4 animate-spin" />}
      {roots?.status === "ready" && (
        <Groups key={view + String(roots.generation)} choose={choose} retry={refresh} />
      )}
    </div>
  );
}
