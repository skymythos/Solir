import { visibleProjectThreadId, parseThreadLink, type ProjectThread } from "@solir/stave";
import { useCallback } from "react";
import { useStaveGraph, useDispatch, useSlice } from "../../primitives/StaveContext";
import type { BlockStructuralDescriptor, StreamBlock } from "@solir/protocol";
import type { ConversationDisplayNode } from "../../lib/turnActivityModel";

export function useOpenThread() {
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  return (id?: string) => void dispatch({ kind: "project.threads", viewKey, pane: "threads", id });
}

export function useThreadHistory(id: string) {
  const graph = useStaveGraph();
  const connected = useSlice((s) => s.connected);
  return useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !connected || visibleProjectThreadId(graph.getState()) !== id) return;
      void graph.dispatcher.dispatch({ kind: "session.loadBlocks", sessionId: id });
    },
    [connected, graph, id]
  );
}

function turnAnchors(
  blocks: readonly BlockStructuralDescriptor[],
  nodes: readonly ConversationDisplayNode[]
) {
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
  return anchors;
}

function* threadReferences(text: string) {
  for (const match of text.matchAll(/\bsolir:\/\/thread\/[^\s)\]>]+/giu)) {
    const link = parseThreadLink(match[0]);
    if (link) yield link.sessionId;
  }
}

function linkedTurns(
  blocks: readonly BlockStructuralDescriptor[],
  content: Readonly<Record<string, StreamBlock>>
) {
  const links = new Map<string, Set<string>>();
  for (const block of blocks) {
    if (block.role !== "assistant" || block.kind !== "text" || !block.turnId) continue;
    const text = content[block.id]?.content;
    if (!text) continue;
    for (const id of threadReferences(text)) {
      const turns = links.get(id) ?? new Set<string>();
      turns.add(block.turnId);
      links.set(id, turns);
    }
  }
  return links;
}

function requestTurns(row: ProjectThread, links: ReadonlyMap<string, Set<string>>) {
  const turns = new Set([row.requestRunId]);
  if (!row.child || row.status === "continued") return turns;
  for (const run of row.activity?.requestRunIds ?? []) turns.add(run);
  if (!row.requestRunId) return links.get(row.child.id) ?? turns;
  return turns;
}

function anchoredRow(row: ProjectThread, turn: string, current: string | undefined): ProjectThread {
  if (!row.child || turn === current) return row;
  return { ...row, requestRunId: turn, status: "continued" };
}

export function threadAnchors(
  rows: readonly ProjectThread[],
  blocks: readonly BlockStructuralDescriptor[],
  nodes: readonly ConversationDisplayNode[],
  content: Readonly<Record<string, StreamBlock>> = {}
) {
  const groups = new Map<string, ProjectThread[]>();
  if (!rows.length) return groups;
  const anchors = turnAnchors(blocks, nodes);
  let links = new Map<string, Set<string>>();
  if (rows.some((row) => row.child && !row.requestRunId)) links = linkedTurns(blocks, content);
  const seen = new Set<string>();
  function place(row: ProjectThread, turn: string, current?: string) {
    const anchor = anchors.get(turn);
    if (!anchor) return;
    const key = JSON.stringify([anchor, row.child?.id ?? row.id]);
    if (seen.has(key)) return;
    seen.add(key);
    const group = groups.get(anchor) ?? [];
    group.push(anchoredRow(row, turn, current));
    groups.set(anchor, group);
  }
  for (const row of rows) {
    const turns = requestTurns(row, links);
    const current = row.requestRunId || [...turns].at(-1);
    for (const turn of turns) place(row, turn, current);
  }
  return groups;
}
