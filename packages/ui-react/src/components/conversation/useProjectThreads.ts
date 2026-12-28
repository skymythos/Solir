import { projectThreads, localProjectMain, type ProjectThread } from "@solir/stave";
import { useMemo } from "react";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import type { BlockStructuralDescriptor } from "@solir/protocol";
import type { ConversationDisplayNode } from "../../lib/turnActivityModel";

export function useProjectThreads() {
  const main = useSlice(localProjectMain);
  const projects = useSlice((s) => s.projects);
  const sessions = useSlice((s) => s.sessions);
  const subagentsBySession = useSlice((s) => s.subagentsBySession);
  return useMemo(() => {
    if (!main) return [];
    return projectThreads({
      activeProjectId: main.projectId ?? null,
      activeSessionId: main.id,
      projects,
      sessions,
      subagentsBySession,
    });
  }, [main, projects, sessions, subagentsBySession]);
}

export function threadListRows(rows: readonly ProjectThread[]) {
  const latest = new Map<string, ProjectThread>();
  for (const row of rows) {
    if (row.status !== "continued") latest.set(row.child?.id || row.id, row);
  }
  return Array.from(latest.values());
}

export function useOpenThread() {
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  return (id?: string) => void dispatch({ kind: "project.threads", viewKey, pane: "threads", id });
}

export function threadAnchors(
  rows: readonly ProjectThread[],
  blocks: readonly BlockStructuralDescriptor[],
  nodes: readonly ConversationDisplayNode[]
) {
  const groups = new Map<string, ProjectThread[]>();
  if (!rows.length) return groups;
  const turns = new Map(blocks.map((block) => [block.id, block.turnId]));
  const anchors = new Map<string, string>();
  for (const node of nodes) {
    if (node.kind === "activity_group") {
      anchors.set(node.turnId, node.id);
      continue;
    }
    const turn = turns.get(node.blockId);
    if (turn) anchors.set(turn, node.blockId);
  }
  for (const row of rows) {
    const anchor = anchors.get(row.requestRunId);
    if (!anchor) continue;
    const group = groups.get(anchor) ?? [];
    group.push(row);
    groups.set(anchor, group);
  }
  return groups;
}
