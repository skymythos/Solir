import { canReceiveFollowUp } from "@solir/stave";
import { useState, useCallback } from "react";
import type { QueueMutationKindName, QueuedMessageItem } from "@solir/protocol";
import { supportsAgentFeature } from "@solir/stave";
import type { IntentDispatcher } from "@solir/stave";
import { useDispatch, useSlice } from "../primitives/StaveContext";
const EMPTY_QUEUE: readonly QueuedMessageItem[] = Object.freeze([]);
function upsertQueue(
  dispatch: IntentDispatcher["dispatch"],
  sessionId: string,
  mutation: QueueMutationKindName,
  fields?: { itemId?: string; prompt?: string; orderedIds?: readonly string[] }
): void {
  void dispatch({ kind: "session.queueUpsert", sessionId, mutation, ...fields });
}

function buildSwappedIds(items: readonly QueuedMessageItem[], index: number, delta: -1 | 1) {
  const target = index + delta;
  if (target < 0 || target >= items.length) return null;
  const ids = items.map((entry) => entry.id);
  const [current, swap] = [ids[index], ids[target]];
  if (!current || !swap) return null;
  [ids[index], ids[target]] = [swap, current];
  return ids;
}

export function useQueueTray() {
  const dispatch = useDispatch();
  const sessionId = useSlice((s) => s.activeSessionId);
  const canOpenSide = useSlice(
    (s) =>
      !s.embeddedProjectThread &&
      s.sessions.some(
        (item) =>
          item.id === sessionId &&
          !item.sideChat &&
          !item.sshHostId &&
          item.executionEnv !== "remote"
      )
  );
  const items = useSlice((s) => s.queuedBySession[s.activeSessionId] ?? EMPTY_QUEUE);
  const steer = useSlice((s) => supportsAgentFeature(s, "steer"));
  const isStreaming = useSlice((s) => s.isStreaming);
  const run = useSlice((s) => s.sessions.find((item) => item.id === sessionId)?.latestRun);
  const connected = useSlice((s) => s.connected);
  let expectedRunId: string | undefined;
  if (isStreaming && run && canReceiveFollowUp(run.status)) expectedRunId = run.runId;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const clearEdit = () => {
    setEditingId(null);
    setEditDraft("");
  };

  return {
    items,
    canOpenSide,
    openSide: (item: QueuedMessageItem) =>
      void dispatch({ kind: "sidechat.open", queueItemId: item.id }),
    editingId,
    editDraft,
    isStreaming,
    expectedRunId,
    paused: !expectedRunId || items[0]?.runId !== expectedRunId || items[0]?.uncertain,
    canDeliver: (item: QueuedMessageItem) =>
      connected &&
      !item.uncertain &&
      (!isStreaming ||
        (steer &&
          Boolean(expectedRunId) &&
          item.runId === expectedRunId &&
          item.model === run?.model &&
          item.effort === run.effort &&
          !item.attachments.length)),
    setEditDraft,
    clearEdit,
    startEdit: (item: QueuedMessageItem) => {
      setEditingId(item.id);
      setEditDraft(item.prompt);
    },
    sendNow: (item: QueuedMessageItem) => {
      if (editingId === item.id) clearEdit();
      if (isStreaming && (!steer || !expectedRunId)) return;
      void dispatch({
        kind: "session.steer",
        sessionId,
        queueItemId: item.id,
        expectedRunId,
        prompt: item.prompt,
        idempotencyKey: crypto.randomUUID(),
      });
    },
    saveEdit: (item: QueuedMessageItem) => {
      const prompt = editDraft.trim();
      if (!prompt) return;
      upsertQueue(dispatch, sessionId, "update", { itemId: item.id, prompt });
      clearEdit();
    },
    move: (idx: number, delta: -1 | 1) => {
      const orderedIds = buildSwappedIds(items, idx, delta);
      if (orderedIds) upsertQueue(dispatch, sessionId, "reorder", { orderedIds });
    },
    remove: (item: QueuedMessageItem) => {
      if (editingId === item.id) clearEdit();
      upsertQueue(dispatch, sessionId, "remove", { itemId: item.id });
    },
  };
}

export function useRestoreQueue() {
  const dispatch = useDispatch();
  const sessionId = useSlice((s) => s.activeSessionId);
  const connected = useSlice((s) => s.connected);
  return useCallback(
    (element: HTMLDivElement | null) => {
      if (element && connected && sessionId)
        void dispatch({ kind: "session.queueList", sessionId });
    },
    [dispatch, connected, sessionId]
  );
}
