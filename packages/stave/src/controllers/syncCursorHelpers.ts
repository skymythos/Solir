import {
  fromBinary,
  ItemDeltaSchema,
  StreamBlockSchema,
  SyncDeltaOp,
  SyncTopic,
  type StreamBlock,
  type SyncCursor,
  type SyncDelta,
} from "@solir/protocol";
import type { StaveState, StaveStoreApi, TopicCursorState } from "../state/store";
import { DELTA_REDUCERS } from "./syncReducers";

export const ALL_SYNC_TOPICS: readonly SyncTopic[] = [
  SyncTopic.SESSIONS,
  SyncTopic.WORKSPACE,
  SyncTopic.SANDBOX,
  SyncTopic.TOOLS,
  SyncTopic.APPROVALS,
  SyncTopic.SETTINGS,
  SyncTopic.DIFFS,
  SyncTopic.CONNECTOR,
  SyncTopic.ORCHESTRATION,
  SyncTopic.EXTENSIBILITY,
  SyncTopic.REMOTE,
];

export type LiveDeltaAction =
  | { readonly kind: "drop" }
  | { readonly kind: "apply" }
  | { readonly kind: "resync"; readonly cursorEpoch: number; readonly cursorSeq: number };

function compareSyncDeltas(a: SyncDelta, b: SyncDelta): number {
  const epochDiff = Number(a.epoch) - Number(b.epoch);
  if (epochDiff !== 0) return epochDiff;
  return Number(a.seq) - Number(b.seq);
}

export function dedupeSortedDeltas(deltas: readonly SyncDelta[]): SyncDelta[] {
  const sorted = [...deltas].toSorted(compareSyncDeltas);
  const out: SyncDelta[] = [];
  for (const delta of sorted) {
    const prev = out[out.length - 1];
    if (prev && prev.epoch === delta.epoch && prev.seq === delta.seq && prev.op === delta.op) {
      continue;
    }
    out.push(delta);
  }
  return out;
}

export function buildCursorForTopic(state: StaveState, topic: SyncTopic): SyncCursor {
  const cur = state.topicCursors[topic];
  if (cur) {
    return {
      $typeName: "solir.clef.v1.SyncCursor",
      topic,
      epoch: BigInt(cur.epoch),
      lastSeq: BigInt(cur.seq),
    };
  }
  return {
    $typeName: "solir.clef.v1.SyncCursor",
    topic,
    epoch: BigInt(state.daemonEpoch),
    lastSeq: 0n,
  };
}

function resolveBaseCursor(state: StaveState, topic: SyncTopic): TopicCursorState {
  const cursor = state.topicCursors[topic];
  if (cursor) return cursor;
  return { epoch: state.daemonEpoch, seq: 0 };
}

function classifySameEpochDelta(
  baseEpoch: number,
  baseSeq: number,
  deltaEpoch: number,
  deltaSeq: number
): LiveDeltaAction {
  if (deltaSeq > 0 && deltaSeq <= baseSeq) return { kind: "drop" };
  if (deltaSeq > baseSeq + 1) {
    return { kind: "resync", cursorEpoch: baseEpoch || deltaEpoch, cursorSeq: baseSeq };
  }
  return { kind: "apply" };
}

export function classifyLiveDelta(
  state: StaveState,
  topic: SyncTopic,
  delta: SyncDelta
): LiveDeltaAction {
  const base = resolveBaseCursor(state, topic);
  const deltaEpoch = Number(delta.epoch);
  const deltaSeq = Number(delta.seq);

  if (base.epoch > 0 && deltaEpoch < base.epoch) return { kind: "drop" };
  if (base.epoch > 0 && deltaEpoch > base.epoch) {
    return { kind: "resync", cursorEpoch: base.epoch, cursorSeq: base.seq };
  }
  return classifySameEpochDelta(base.epoch, base.seq, deltaEpoch, deltaSeq);
}

function nextSessionSeqState(
  state: StaveState,
  sid: string,
  epoch: number,
  seq: number
): Pick<StaveState, "lastEpochBySession" | "lastSeqBySession"> {
  if (!sid) {
    return {
      lastEpochBySession: state.lastEpochBySession,
      lastSeqBySession: state.lastSeqBySession,
    };
  }
  const prevEpoch = state.lastEpochBySession[sid] ?? 0;
  const prevSeq = state.lastSeqBySession[sid] ?? 0;
  let nextSeq = Math.max(prevSeq, seq);
  if (epoch > prevEpoch) {
    nextSeq = seq;
  }
  return {
    lastEpochBySession: { ...state.lastEpochBySession, [sid]: Math.max(prevEpoch, epoch) },
    lastSeqBySession: { ...state.lastSeqBySession, [sid]: nextSeq },
  };
}

function isStaleSessionDelta(state: StaveState, delta: SyncDelta): boolean {
  const sid = delta.sessionId;
  const seq = Number(delta.seq);
  const epoch = Number(delta.epoch);
  if (!sid || seq <= 0) return false;
  const prevEpoch = state.lastEpochBySession[sid] ?? 0;
  if (epoch < prevEpoch) return true;
  if (epoch > prevEpoch) return false;
  return seq <= (state.lastSeqBySession[sid] ?? 0);
}

function isStaleTopicDelta(state: StaveState, topic: number, epoch: number, seq: number): boolean {
  if (topic <= 0 || seq <= 0) return false;
  const prev = state.topicCursors[topic];
  if (!prev) return false;
  if (epoch < prev.epoch) return true;
  if (epoch > prev.epoch) return false;
  return seq <= prev.seq;
}

export function nextTopicCursorsPatch(
  state: StaveState,
  topic: number,
  epoch: number,
  seq: number
): Readonly<Record<number, TopicCursorState>> {
  if (topic <= 0) return state.topicCursors;
  const prev = state.topicCursors[topic];
  if (prev && epoch < prev.epoch) return state.topicCursors;
  let nextSeq = seq;
  if (prev && epoch === prev.epoch) {
    nextSeq = Math.max(prev.seq, seq);
  }
  return { ...state.topicCursors, [topic]: { epoch, seq: nextSeq } };
}

function extractTouchedBlockId(delta: SyncDelta): string | null {
  if (delta.op === SyncDeltaOp.ITEM_DELTA) {
    return fromBinary(ItemDeltaSchema, delta.payload).blockId;
  }
  if (delta.op === SyncDeltaOp.ITEM_STARTED || delta.op === SyncDeltaOp.ITEM_COMPLETED) {
    return fromBinary(StreamBlockSchema, delta.payload).id;
  }
  return null;
}

export function applySingleDeltaToStore(
  store: StaveStoreApi,
  delta: SyncDelta,
  onA2uiBlock?: (block: StreamBlock) => void
): void {
  if (delta.op === SyncDeltaOp.REPLAY_COMPLETE) return;
  const epoch = Number(delta.epoch);
  const seq = Number(delta.seq);
  let applied = false;
  store.setState((state) => {
    if (delta.topic > 0) {
      if (isStaleTopicDelta(state, delta.topic, epoch, seq)) return state;
      const reducer = DELTA_REDUCERS[delta.op];
      if (!reducer) return state;
      const patch = reducer(state, delta);
      applied = true;
      return {
        ...state,
        ...patch,
        daemonEpoch: Math.max(state.daemonEpoch, epoch),
        topicCursors: nextTopicCursorsPatch(state, delta.topic, epoch, seq),
      };
    }
    if (isStaleSessionDelta(state, delta)) return state;
    const reducer = DELTA_REDUCERS[delta.op];
    if (!reducer) return state;
    const patch = reducer(state, delta);
    applied = true;
    const sessionSeqs = nextSessionSeqState(state, delta.sessionId, epoch, seq);
    return {
      ...state,
      ...patch,
      ...sessionSeqs,
      daemonEpoch: Math.max(state.daemonEpoch, epoch),
      topicCursors: nextTopicCursorsPatch(state, delta.topic, epoch, seq),
    };
  });
  if (!applied || !onA2uiBlock) return;
  const touchedId = extractTouchedBlockId(delta);
  if (!touchedId) return;
  const blk = store.getState().blocksById[touchedId];
  if (blk && blk.kind === "a2ui") {
    onA2uiBlock(blk);
  }
}

export function clearTopicPending(
  pending: Readonly<Record<number, true>>,
  topic: number
): Readonly<Record<number, true>> {
  if (!pending[topic]) return pending;
  const next = { ...pending };
  delete next[topic];
  return next;
}
