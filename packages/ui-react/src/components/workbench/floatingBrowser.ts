import { activeToolOptions, isBoundResource, type StaveState } from "@solir/stave";

export function floatingBrowser(state: StaveState) {
  const id = state.activeBrowserTabId;
  if (!id || !state.workbenchOpen || state.workbenchTab !== "browser") return false;
  if (!state.browserAvailable || state.browserAnnotationMode) return false;
  return (
    !!activeToolOptions(state).browserComposer &&
    isBoundResource(state, "browser", id) &&
    state.browserTabs.some((tab) => tab.tabId === id)
  );
}
