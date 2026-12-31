import { workerRun, working } from "../portal/workerTasks";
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
  const projectConfig = useSlice((s) => s.projectConfig);
  const streamingBySession = useSlice((s) => s.streamingBySession);
  const stopBySession = useSlice((s) => s.stopBySession);
  const approvalsById = useSlice((s) => s.approvalsById);
  return useMemo(() => {
    if (!main) return [];
    return projectThreads({
      activeProjectId: main.projectId ?? null,
      activeSessionId: main.id,
      projects,
      sessions,
      subagentsBySession,
      projectConfig,
      streamingBySession,
      stopBySession,
      approvalsById,
    });
  }, [
    main,
    projects,
    sessions,
    subagentsBySession,
    projectConfig,
    streamingBySession,
    stopBySession,
    approvalsById,
  ]);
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

function liveWorker(row: ProjectThread) {
  if (row.status === "continued" || !row.activity || !row.child || !working(row.activity))
    return false;
  const run = workerRun(row.activity);
  return Boolean(run && (!row.child.latestRun?.runId || row.child.latestRun.runId === run));
}

function docked(row: ProjectThread, activeBatches: ReadonlySet<string>) {
  if (!row.child || row.status === "continued" || row.status === "pending") return false;
  return activeBatches.has(row.requestRunId);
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
  const activeBatches = new Set(rows.filter(liveWorker).map((row) => row.requestRunId));
  for (const row of rows) {
    if (docked(row, activeBatches)) continue;
    const anchor = anchors.get(row.requestRunId);
    if (!anchor) continue;
    const group = groups.get(anchor) ?? [];
    group.push(row);
    groups.set(anchor, group);
  }
  return groups;
}
