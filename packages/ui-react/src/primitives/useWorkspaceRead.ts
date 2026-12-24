import { useCallback, useState, useMemo } from "react";
import { repositoryReader } from "@solir/stave";
import { useSlice, useStaveGraph } from "./StaveContext";

export function useRepository(root: string) {
  const graph = useStaveGraph();
  const view = useSlice((s) => s.sessionViewKey);
  const tab = useSlice((s) => s.activeWorkspaceTabId);
  return useMemo(
    () => ({ reader: repositoryReader(graph, root), key: JSON.stringify([view, tab, root]) }),
    [graph, view, tab, root]
  );
}

type Result<T> = { key: string; data?: T; failed?: boolean };
export function useWorkspaceRead<T>(scope: string, read: () => Promise<T>) {
  const [attempt, update] = useState(0);
  const [result, set] = useState<Result<T>>();
  const key = JSON.stringify([scope, attempt]);
  const mount = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return;
      let active = true;
      void read().then(
        (data) => {
          if (active) set({ key, data });
        },
        () => {
          if (active) set({ key, failed: true });
        }
      );
      return () => {
        active = false;
      };
    },
    [key, read]
  );
  const retry = () => update((n) => n + 1);
  if (result?.key !== key) return { mount, retry, data: undefined, failed: false };
  return { mount, retry, ...result };
}
