import { workspaceLimits } from "@solir/stave";
import { useCallback, useId, useRef, useState } from "react";
import type { FileSearch, FileSearchLine } from "@solir/stave";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";

export type SearchSeed = { text: string; viewKey: string; tabId: string; focus: Element | null };

export function useProjectSearch(endFind: () => void) {
  const viewKey = useSlice((s) => s.sessionViewKey);
  const tabId = useSlice((s) => s.activeWorkspaceTabId);
  const [seed, start] = useState<SearchSeed>();
  function show(value = "") {
    start({
      text: value.split(/[\n\r]/, 1)[0] ?? "",
      viewKey,
      tabId,
      focus: document.activeElement,
    });
  }
  const current = seed?.viewKey === viewKey && seed.tabId === tabId;
  return { show, seed: current && seed, close: () => start(undefined), endFind };
}

export type ProjectSearch = ReturnType<typeof useProjectSearch>;
type Criteria = { query: string; fileMask: string; directory: string };

function matchingResult(result: FileSearch | undefined, id: string) {
  if (result?.id === id) return result;
}
function invalid(query: string) {
  return /[\0\r\n]/.test(query) || [...query].length > workspaceLimits.query;
}

function useContentRequest(
  enabled: boolean,
  { query, fileMask, directory }: Criteria,
  viewKey: string,
  id: string
) {
  const { scheduler } = useStaveGraph();
  const dispatch = useDispatch();
  return useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !enabled) return;
      const timer = scheduler.schedule(
        "projectSearch",
        () =>
          void dispatch({
            kind: "files.search",
            viewKey,
            id,
            query,
            fileMask,
            directory,
          })
      );
      return () => {
        timer.cancel();
        void dispatch({ kind: "files.endSearch", id });
      };
    },
    [enabled, dispatch, viewKey, id, scheduler, query, fileMask, directory]
  );
}

export function useSearchForm(search: ProjectSearch, seed: SearchSeed) {
  const dispatch = useDispatch();
  const result = useSlice((s) => s.fileSearch);
  const recall = useSlice((s) => s.searchRecall);
  const [criteria, setCriteria] = useState({
    query: seed.text,
    fileMask: recall?.fileMask ?? "",
    directory: "",
    revision: 0,
  });
  const [cursor, move] = useState(0);
  const [folders, chooseFolder] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const chosen = useRef(false);
  const name = useId();
  const { query, revision } = criteria;
  const id = name + "-" + revision;
  const empty = !query.trim();
  const wrong = invalid(query);
  const enabled = !empty && !wrong;
  const request = useContentRequest(enabled, criteria, seed.viewKey, id);
  const attach = useCallback((node: HTMLInputElement | null) => {
    input.current = node;
    node?.focus();
  }, []);
  function change(patch: Partial<Criteria>) {
    move(0);
    setCriteria((prev) => ({ ...prev, ...patch, revision: prev.revision + 1 }));
  }
  function close() {
    void dispatch({ kind: "files.endSearch", id, remember: true });
    search.close();
  }
  function open(line: FileSearchLine) {
    chosen.current = true;
    search.endFind();
    close();
    void dispatch({ kind: "project.readFile", path: line.path, line: line.line });
  }
  function restore(event: Event) {
    event.preventDefault();
    if (!chosen.current && seed.focus instanceof HTMLElement && seed.focus.isConnected)
      seed.focus.focus();
  }
  const active = matchingResult(result, id);
  const history = (empty && recall?.queries) || [];
  const matches = (active && active.matches) || [];
  const count = history.length + matches.length;
  const index = Math.max(0, Math.min(cursor, count - 1));
  function pick(position: number) {
    const hit = matches[position];
    if (hit) return open(hit);
    const previous = history[position];
    if (!previous) return;
    change({ query: previous });
    input.current?.focus();
  }
  return {
    criteria,
    attach,
    request,
    change,
    close,
    restore,
    wrong,
    empty,
    input,
    id,
    recall,
    folders,
    chooseFolder,
    result: active,
    matches,
    history,
    count,
    index,
    move,
    pick,
  };
}
export type SearchForm = ReturnType<typeof useSearchForm>;
