import type { StaveState } from "./types";
import { selectedFile } from "../types/fileDocument";
export type * from "./navigationTypes";

export function navigationTrail(state: StaveState) {
  return state.codeNavigation.trails.get(state.sessionViewKey);
}

export function navigationChanged(state: StaveState, previous: StaveState) {
  if (
    state.sessionViewKey !== previous.sessionViewKey ||
    state.activeWorkspaceTabId !== previous.activeWorkspaceTabId
  )
    return true;
  if (
    state.activeTab !== previous.activeTab ||
    state.workbenchOpen !== previous.workbenchOpen ||
    state.connected !== previous.connected
  )
    return true;
  const current = selectedFile(state);
  const before = selectedFile(previous);
  return (
    current.requestId !== before.requestId ||
    current.revision !== before.revision ||
    current.viewer?.handler !== before.viewer?.handler
  );
}
