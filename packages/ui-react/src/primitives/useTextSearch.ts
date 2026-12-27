import { useStaveGraph } from "./StaveContext";
import { useEffect, useMemo, useState } from "react";
import { findMatches, noMatches, type SearchFlags, type SearchResult } from "./findMatches";
import SearchWorker from "./find.worker?worker&inline";

type Response = { text: string; options: SearchFlags; result: SearchResult };

export function useTextSearch(text: string, flags: SearchFlags): SearchResult {
  const { scheduler } = useStaveGraph();
  const { query, sensitive, whole, regex } = flags;
  const options = useMemo(
    () => ({ query, sensitive, whole, regex }),
    [query, sensitive, whole, regex]
  );
  const [reply, receive] = useState<Response>();
  useEffect(() => {
    if (!options.regex || !options.query || !text) return;
    let worker: Worker;
    try {
      worker = new SearchWorker();
    } catch {
      let active = true;
      queueMicrotask(() => {
        if (active) receive({ text, options, result: { hits: [], failure: "noRegex" } });
      });
      return () => {
        active = false;
      };
    }
    const { port1, port2 } = new MessageChannel();
    let active = true;
    function stop() {
      active = false;
      port1.close();
      worker.terminate();
      timer.cancel();
    }
    const finish = (result: SearchResult) => {
      if (!active) return;
      stop();
      receive({ text, options, result });
    };
    const timer = scheduler.schedule("regexSearch", () => finish({ hits: [], failure: "slow" }));
    port1.addEventListener("message", (event: MessageEvent<SearchResult>) => finish(event.data));
    port1.start();
    worker.addEventListener("error", () => finish({ hits: [], failure: "noRegex" }));
    worker.postMessage({ text, options }, [port2]);
    return stop;
  }, [text, options, scheduler]);
  return useMemo(() => {
    if (!query || !text) return noMatches;
    if (!regex) return findMatches(text, options);
    if (typeof Worker === "undefined") return { hits: [], failure: "noRegex" };
    if (reply?.text === text && reply.options === options) return reply.result;
    return { hits: [], pending: true };
  }, [options, text, query, regex, reply]);
}
