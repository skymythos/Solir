import type { WorkspaceLayoutMode } from "./viewTypes";
export function parseWorkspaceLayoutMode(raw: unknown): WorkspaceLayoutMode | null {
  if (raw === "chat" || raw === "split" || raw === "full") return raw;
  return null;
}

const NEXT_LAYOUT_MODE: Readonly<Record<WorkspaceLayoutMode, WorkspaceLayoutMode>> = {
  chat: "split",
  split: "full",
  full: "chat",
};

export function cycleWorkspaceLayoutMode(current: WorkspaceLayoutMode): WorkspaceLayoutMode {
  return NEXT_LAYOUT_MODE[current];
}
