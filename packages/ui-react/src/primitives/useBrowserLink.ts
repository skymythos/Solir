import { useStaveGraph, useSlice } from "./StaveContext";

export function useBrowserLink() {
  const graph = useStaveGraph();
  const owner = useSlice((s) => s.sessionViewKey);
  return async (url: string) => {
    if (graph.getState().sessionViewKey !== owner) return false;
    const tabId = "btab-" + crypto.randomUUID();
    try {
      await graph.dispatcher.dispatch({ kind: "browser.openTab", tabId, url, mode: "user" });
    } catch {
      return false;
    }
    const next = graph.getState();
    return (
      next.sessionViewKey === owner &&
      next.activeBrowserTabId === tabId &&
      next.browserTabs.some((tab) => tab.tabId === tabId && tab.mode === "user")
    );
  };
}
