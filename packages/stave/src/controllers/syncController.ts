import { restoreRuns } from "../clef/runProjection";
import { parseSessionSnapshot, restoreStreamBlocks } from "../clef/streamSnapshot";
import { availableSession } from "../state/projectSessions";
import {
  BootstrapResponseSchema,
  fromBinary,
  ReplayCompletePayloadSchema,
  SyncDeltaOp,
  SyncTopic,
  type StreamBlock,
  type SyncCursor,
  type SyncDelta,
  type SyncSnapshot,
} from "@solir/protocol";
import type { ClefClient } from "../clef/client";
import type { StaveStoreApi } from "../state/types";
export { updateSessionStreaming } from "./syncReducers";
import {
  ALL_SYNC_TOPICS,
  applySingleDeltaToStore,
  buildCursorForTopic,
  classifyLiveDelta,
  clearTopicPending,
  dedupeSortedDeltas,
  nextTopicCursorsPatch,
} from "./syncCursorHelpers";

export { ALL_SYNC_TOPICS };

export class SyncCoordinator {
  private readonly store: StaveStoreApi;
  private readonly barrierByTopic = new Map<number, SyncDelta[]>();
  private readonly resyncInFlight = new Set<number>();
  private readonly onBlock?: (block: StreamBlock) => void;
  private clef: ClefClient | null = null;

  constructor(store: StaveStoreApi, onBlock?: (block: StreamBlock) => void) {
    this.store = store;
    this.onBlock = onBlock;
  }

  attachClef(clef: ClefClient): void {
    this.clef = clef;
  }

  async withBootstrapBarrier(load: () => Promise<void>): Promise<void> {
    const topic = SyncTopic.SESSIONS;
    if (this.barrierByTopic.has(topic)) return load();
    const queue: SyncDelta[] = [];
    this.barrierByTopic.set(topic, queue);
    try {
      await load();
    } finally {
      if (!this.resyncInFlight.has(topic) && this.barrierByTopic.get(topic) === queue)
        this.barrierByTopic.delete(topic);
    }
  }

  async beginSyncHello(topics: readonly SyncTopic[] = ALL_SYNC_TOPICS): Promise<void> {
    if (!this.clef || topics.length === 0) return;
    const state = this.store.getState();
    const cursors: SyncCursor[] = [];
    const nextPending: Record<number, true> = { ...state.replayPendingByTopic };
    for (const topic of topics) {
      if (!this.barrierByTopic.has(topic)) {
        this.barrierByTopic.set(topic, []);
      }
      this.resyncInFlight.add(topic);
      nextPending[topic] = true;
      cursors.push(buildCursorForTopic(state, topic));
    }
    this.store.setState({ replayPendingByTopic: nextPending });
    await this.clef.sendSyncHello(cursors, "stave");
  }

  handleSyncDelta(delta: SyncDelta): void {
    if (delta.op === SyncDeltaOp.REPLAY_COMPLETE) {
      this.handleReplayComplete(delta);
      return;
    }
    const topic = delta.topic;
    if (topic === SyncTopic.UNSPECIFIED) {
      applySingleDeltaToStore(this.store, delta, this.onBlock);
      return;
    }
    if (this.barrierByTopic.has(topic)) {
      this.bufferDuringBarrier(topic, delta);
      return;
    }
    this.processLiveDelta(topic, delta);
  }

  handleSyncSnapshot(snapshot: SyncSnapshot): void {
    const snapEpoch = Number(snapshot.epoch);
    const snapSeq = Number(snapshot.seq);
    const topic = snapshot.topic;
    const cursor = this.store.getState().topicCursors[topic];
    if (
      cursor &&
      (snapEpoch < cursor.epoch || (snapEpoch === cursor.epoch && snapSeq < cursor.seq))
    )
      return;
    const buffered = this.barrierByTopic.get(topic) ?? [];
    this.barrierByTopic.delete(topic);
    this.resyncInFlight.delete(topic);
    applyBootstrapSnapshotToStore(this.store, snapshot);
    const postSnapshot = dedupeSortedDeltas(buffered).filter(
      (d) =>
        Number(d.epoch) > snapEpoch || (Number(d.epoch) === snapEpoch && Number(d.seq) > snapSeq)
    );
    this.drainContiguousDeltas(topic, snapEpoch, snapSeq, postSnapshot);
  }

  private bufferDuringBarrier(topic: number, delta: SyncDelta): void {
    const state = this.store.getState();
    const curEpoch = state.topicCursors[topic]?.epoch ?? state.daemonEpoch;
    if (curEpoch > 0 && Number(delta.epoch) < curEpoch) return;
    const queue = this.barrierByTopic.get(topic);
    if (!queue) return;
    queue.push(delta);
  }

  private processLiveDelta(topic: SyncTopic, delta: SyncDelta): void {
    const action = classifyLiveDelta(this.store.getState(), topic, delta);
    if (action.kind === "drop") return;
    if (action.kind === "resync") {
      this.enterResyncWithDelta(topic, action.cursorEpoch, action.cursorSeq, delta);
      return;
    }
    applySingleDeltaToStore(this.store, delta, this.onBlock);
  }

  private enterResyncWithDelta(
    topic: SyncTopic,
    cursorEpoch: number,
    cursorSeq: number,
    delta: SyncDelta
  ): void {
    const queue = this.barrierByTopic.get(topic) ?? [];
    queue.push(delta);
    this.barrierByTopic.set(topic, queue);
    this.sendTopicResync(topic, cursorEpoch, cursorSeq);
  }

  private sendTopicResync(topic: SyncTopic, cursorEpoch: number, cursorSeq: number): void {
    this.store.setState((s) => ({
      replayPendingByTopic: { ...s.replayPendingByTopic, [topic]: true },
    }));
    if (this.resyncInFlight.has(topic) || !this.clef) return;
    this.resyncInFlight.add(topic);
    void this.clef.sendSyncHello(
      [
        {
          $typeName: "solir.clef.v1.SyncCursor",
          topic,
          epoch: BigInt(cursorEpoch),
          lastSeq: BigInt(cursorSeq),
        },
      ],
      "stave"
    );
  }

  private handleReplayComplete(delta: SyncDelta): void {
    const payload = fromBinary(ReplayCompletePayloadSchema, delta.payload);
    const topic = payload.topic || delta.topic;
    const replayEpoch = Number(payload.epoch || delta.epoch);
    const replayLastSeq = Number(payload.lastSeq || delta.seq);
    const buffered = this.barrierByTopic.get(topic) ?? [];
    this.barrierByTopic.delete(topic);
    this.resyncInFlight.delete(topic);

    const prevCursor = this.store.getState().topicCursors[topic];
    let baselineSeq = 0;
    if (prevCursor && prevCursor.epoch === replayEpoch) {
      baselineSeq = prevCursor.seq;
    }
    this.store.setState((s) => ({
      replayPendingByTopic: clearTopicPending(s.replayPendingByTopic, topic),
      daemonEpoch: Math.max(s.daemonEpoch, replayEpoch),
    }));

    const relevant = dedupeSortedDeltas(buffered).filter((d) => {
      const e = Number(d.epoch);
      if (e < replayEpoch) return false;
      if (e === replayEpoch && Number(d.seq) <= baselineSeq) return false;
      return true;
    });
    const appliedSeq = this.drainContiguousDeltas(topic, replayEpoch, baselineSeq, relevant);
    if (this.barrierByTopic.has(topic)) return;
    const finalSeq = Math.max(appliedSeq, replayLastSeq);
    this.store.setState((s) => ({
      topicCursors: nextTopicCursorsPatch(s, topic, replayEpoch, finalSeq),
    }));
  }

  private drainContiguousDeltas(
    topic: SyncTopic,
    expectedEpoch: number,
    startSeq: number,
    deltas: readonly SyncDelta[]
  ): number {
    let currentSeq = startSeq;
    for (let i = 0; i < deltas.length; i += 1) {
      const item = deltas[i]!;
      const itemEpoch = Number(item.epoch);
      const itemSeq = Number(item.seq);
      if (itemEpoch > expectedEpoch || itemSeq > currentSeq + 1) {
        this.barrierByTopic.set(topic, deltas.slice(i));
        this.sendTopicResync(topic, expectedEpoch, currentSeq);
        return currentSeq;
      }
      if (itemEpoch === expectedEpoch && itemSeq > currentSeq) {
        applySingleDeltaToStore(this.store, item, this.onBlock);
        currentSeq = itemSeq;
      }
    }
    return currentSeq;
  }
}

function applyBootstrapSnapshotToStore(store: StaveStoreApi, snapshot: SyncSnapshot): void {
  const boot = fromBinary(BootstrapResponseSchema, snapshot.payload);
  const parsed = parseSessionSnapshot(boot, store.getState());
  const { topic } = snapshot;
  const epoch = Number(snapshot.epoch);
  store.setState((state) => {
    const shared = {
      ...parsed,
      connected: true,
      runtimeMode: "live" as const,
      sandbox: parsed.sandbox ?? state.sandbox,
      replayPendingByTopic: clearTopicPending(state.replayPendingByTopic, topic),
      daemonEpoch: Math.max(state.daemonEpoch, epoch),
      topicCursors: nextTopicCursorsPatch(state, topic, epoch, Number(snapshot.seq)),
    };
    if (topic !== SyncTopic.SESSIONS) return { ...shared, sessions: state.sessions };
    const streams = restoreStreamBlocks(state, parsed.sessions, boot.initialBlocks);
    if (
      !state.activeSessionId &&
      (!state.activeProjectId ||
        parsed.projects.some((p) => p.id === state.activeProjectId && !p.archived))
    )
      return {
        ...shared,
        ...streams,
        ...restoreRuns(parsed.sessions, state.activeSessionId, state.pendingReceipts),
      };
    const session = availableSession(parsed.sessions, parsed.projects, state.activeSessionId);
    const activeSessionId = session?.id ?? "";
    const activeProjectId = session?.projectId ?? null;
    return {
      ...shared,
      ...streams,
      ...restoreRuns(parsed.sessions, activeSessionId, state.pendingReceipts),
      activeSessionId,
      activeProjectId,
    };
  });
}
