import { useMemo } from "react";
import {
  blockResources,
  collectResources,
  type ConversationResource,
  type StaveState,
} from "@solir/stave";
import type { BlockStructuralDescriptor } from "@solir/protocol";
import { useSlice, useStaveGraph } from "../../primitives/StaveContext";

const resources = new WeakMap<
  readonly BlockStructuralDescriptor[],
  readonly ConversationResource[]
>();
const empty: readonly ConversationResource[] = [];
function recentRows(
  descriptors: readonly BlockStructuralDescriptor[] | undefined,
  blocks: StaveState["blocksById"]
) {
  if (!descriptors) return empty;
  const cached = resources.get(descriptors);
  if (cached) return cached;
  const rows: ConversationResource[] = [];
  for (let n = descriptors.length - 1; n >= 0; n--) {
    const desc = descriptors[n];
    if (!desc || desc.streaming) continue;
    const block = blocks[desc.id];
    if (block) rows.push(...blockResources(block));
  }
  resources.set(descriptors, rows);
  return rows;
}

export function useConversationResources() {
  const graph = useStaveGraph();
  const descriptors = useSlice((s) => s.blockDescriptorsBySession[s.activeSessionId]);
  const history = useSlice((s) => s.historyBySession[s.activeSessionId]);
  const page = useSlice((s) => s.resourcesBySession[s.activeSessionId]);
  const active = page && page.epoch === history?.epoch && page;
  const rows = (active && active.rows) || empty;
  const groups = useMemo(
    () => collectResources([...recentRows(descriptors, graph.getState().blocksById), ...rows]),
    [descriptors, graph, rows]
  );
  const cursor = active || history;
  return { ...groups, earlier: Boolean(cursor?.cursor), status: active && active.status };
}

const sourcesByTurn = new WeakMap<
  readonly BlockStructuralDescriptor[],
  ReadonlyMap<string, readonly ConversationResource[]>
>();
function turnSources(state: StaveState, id: string, turnId: string) {
  const list = state.blockDescriptorsBySession[id];
  if (!list) return empty;
  const cached = sourcesByTurn.get(list);
  if (cached) return cached.get(turnId) ?? empty;
  const byTurn = new Map<string, ConversationResource[]>();
  for (const row of recentRows(list, state.blocksById)) {
    if (row.group !== "sources" || !row.turnId) continue;
    const seen = byTurn.get(row.turnId) ?? [];
    seen.push(row);
    byTurn.set(row.turnId, seen);
  }
  for (const [key, rows] of byTurn) byTurn.set(key, collectResources(rows).sources);
  sourcesByTurn.set(list, byTurn);
  return byTurn.get(turnId) ?? empty;
}

export function useTurnSources(id: string, turnId: string) {
  return useSlice((s) => turnSources(s, id, turnId));
}

export function sessionReferencesFile(state: StaveState, id: string, path: string) {
  const matches = (row: ConversationResource) =>
    row.group === "sources" &&
    row.kind === "file" &&
    (!row.sourceSessionId || row.sourceSessionId === id) &&
    row.value.split("#")[0] === path;
  if (recentRows(state.blockDescriptorsBySession[id], state.blocksById).some(matches)) return true;
  const page = state.resourcesBySession[id];
  return Boolean(
    page && page.epoch === state.historyBySession[id]?.epoch && page.rows.some(matches)
  );
}
