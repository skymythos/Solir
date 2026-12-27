import { protectedFile } from "../types/fileDocument";
import { detachedTabId } from "./workspaceTabs";
import type { WorkspaceTabDescriptor } from "../types/workspace";
import type { StaveState } from "./types";

export function hasPageNotes(state: StaveState, id?: string) {
  return Boolean(id && state.browserAnnotations.some((note) => note.tabId === id));
}

export function tabCloseBlocker(state: StaveState, tabId: string) {
  if (protectedFile(state, tabId)) return "web:files.finishEditing";
  const tab = state.workspaceTabs.find((item) => item.id === tabId);
  if (tab?.kind === "browser" && hasPageNotes(state, tab.targetId))
    return "web:page.finishAnnotations";
}

export function canCloseInGroup(state: StaveState, tab: WorkspaceTabDescriptor) {
  return (
    !tab.pinned &&
    !tabCloseBlocker(state, tab.id) &&
    !state.detachedTabIds.includes(detachedTabId(state.activeSessionId, tab.id))
  );
}
