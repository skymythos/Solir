import { useCallback, useEffect, useRef, useState } from "react";
import { useStaveGraph } from "./StaveContext";
import { mountTerminal, type TerminalRuntime } from "./terminalRuntime";
import type { SearchFlags } from "./findMatches";

export function useTerminal(
  id: string,
  connected: boolean,
  size: number,
  { flags, open }: { flags: SearchFlags; open: boolean }
) {
  const graph = useStaveGraph();
  const instance = useRef<TerminalRuntime | null>(null);
  const [failed, fail] = useState(false);
  const [url, destination] = useState("");
  const [pasteFailed, pasteError] = useState(false);
  const [interrupted, warn] = useState(false);
  const [scrolled, scroll] = useState(false);
  const [selected, selection] = useState(false);
  const [count, result] = useState({ resultIndex: -1, resultCount: 0 });
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      const runtime = mountTerminal(node, graph, id, {
        failed: () => fail(true),
        interrupted: () => warn(true),
        destination,
        pasteError,
        scroll,
        selection,
        result,
      });
      if (!runtime) return;
      instance.current = runtime;
      return () => {
        instance.current = null;
        runtime.dispose();
      };
    },
    [graph, id]
  );

  useEffect(() => {
    instance.current?.setOptions(size, connected);
  }, [size, connected]);
  useEffect(() => {
    if (open) return void instance.current?.search(flags, 0);
    instance.current?.search({ ...flags, query: "" }, 0);
  }, [flags, open]);
  return {
    selected,
    count,
    scrolled,
    interrupted,
    failed,
    attach,
    url,
    pasteFailed,
    paste: () => void instance.current?.paste(),
    dismiss: () => {
      warn(false);
      pasteError(false);
    },
    focus: () => instance.current?.focus(),
    select: () => instance.current?.selectAll(),
    clear: () => instance.current?.clear(),
    bottom: () => instance.current?.bottom(),
    query: (step: number) => instance.current?.search(flags, step),
    text: () => instance.current?.selected() ?? "",
  };
}
