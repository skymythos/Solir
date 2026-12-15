import type { WorkspaceTabDescriptor } from "@solir/protocol";

export type DelightBridge = {
  readonly detachTab?: (tabId: string, kind: string, title: string) => unknown;
  readonly restoreTab?: (tabId: string) => unknown;
};

export function getDesktopDelight(): DelightBridge | undefined {
  if (typeof window === "undefined") return undefined;
  const win = window as unknown as {
    readonly solirElectronBridge?: { readonly desktopDelight?: DelightBridge };
    readonly solirElectron?: { readonly desktopDelight?: DelightBridge };
  };
  return win.solirElectronBridge?.desktopDelight ?? win.solirElectron?.desktopDelight;
}

function partitionTabIdsByPin(tabs: readonly WorkspaceTabDescriptor[]): {
  readonly pinnedIds: readonly string[];
  readonly unpinnedIds: readonly string[];
} {
  const pinnedIds: string[] = [];
  const unpinnedIds: string[] = [];
  for (const tab of tabs) {
    if (tab.pinned) {
      pinnedIds.push(tab.id);
      continue;
    }
    unpinnedIds.push(tab.id);
  }
  return { pinnedIds, unpinnedIds };
}

function moveIdToTargetSlot(
  ids: readonly string[],
  draggedId: string,
  targetId: string
): readonly string[] {
  const targetIndex = ids.indexOf(targetId);
  if (targetIndex < 0) return ids;
  const withoutDragged = ids.filter((id) => id !== draggedId);
  withoutDragged.splice(targetIndex, 0, draggedId);
  return withoutDragged;
}

function orderChanged(
  tabs: readonly WorkspaceTabDescriptor[],
  nextIds: readonly string[]
): boolean {
  if (tabs.length !== nextIds.length) return true;
  for (let i = 0; i < tabs.length; i += 1) {
    if (tabs[i]?.id !== nextIds[i]) return true;
  }
  return false;
}

function applyPartitionedMove(
  pinnedIds: readonly string[],
  unpinnedIds: readonly string[],
  dragged: WorkspaceTabDescriptor,
  target: WorkspaceTabDescriptor
): readonly string[] {
  const draggedPinned = Boolean(dragged.pinned);
  const targetPinned = Boolean(target.pinned);
  if (draggedPinned && targetPinned) {
    return [...moveIdToTargetSlot(pinnedIds, dragged.id, target.id), ...unpinnedIds];
  }
  if (!draggedPinned && !targetPinned) {
    return [...pinnedIds, ...moveIdToTargetSlot(unpinnedIds, dragged.id, target.id)];
  }
  if (draggedPinned) {
    const nextPinned = [...pinnedIds.filter((id) => id !== dragged.id), dragged.id];
    return [...nextPinned, ...unpinnedIds];
  }
  const nextUnpinned = [dragged.id, ...unpinnedIds.filter((id) => id !== dragged.id)];
  return [...pinnedIds, ...nextUnpinned];
}

export function computeReorderedTabIds(
  tabs: readonly WorkspaceTabDescriptor[],
  draggedId: string,
  targetId: string
): readonly string[] | null {
  if (!draggedId || !targetId || draggedId === targetId) return null;
  const draggedTab = tabs.find((tab) => tab.id === draggedId);
  const targetTab = tabs.find((tab) => tab.id === targetId);
  if (!draggedTab || !targetTab) return null;

  const { pinnedIds, unpinnedIds } = partitionTabIdsByPin(tabs);
  const nextIds = applyPartitionedMove(pinnedIds, unpinnedIds, draggedTab, targetTab);
  if (!orderChanged(tabs, nextIds)) return null;
  return nextIds;
}

function shiftIdInGroup(
  ids: readonly string[],
  tabId: string,
  direction: "left" | "right"
): readonly string[] | null {
  const idx = ids.indexOf(tabId);
  if (idx < 0) return null;
  let nextIdx = idx + 1;
  if (direction === "left") nextIdx = idx - 1;
  if (nextIdx < 0 || nextIdx >= ids.length) return null;
  const copy = [...ids];
  const moved = copy.splice(idx, 1)[0];
  if (!moved) return null;
  copy.splice(nextIdx, 0, moved);
  return copy;
}

export function computeKeyboardReorderedTabIds(
  tabs: readonly WorkspaceTabDescriptor[],
  tabId: string,
  direction: "left" | "right"
): readonly string[] | null {
  const target = tabs.find((tab) => tab.id === tabId);
  if (!target) return null;
  const { pinnedIds, unpinnedIds } = partitionTabIdsByPin(tabs);
  if (target.pinned) {
    const nextPinned = shiftIdInGroup(pinnedIds, tabId, direction);
    if (!nextPinned) return null;
    return [...nextPinned, ...unpinnedIds];
  }
  const nextUnpinned = shiftIdInGroup(unpinnedIds, tabId, direction);
  if (!nextUnpinned) return null;
  return [...pinnedIds, ...nextUnpinned];
}
