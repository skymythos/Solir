import {
  AttentionAckResponseSchema,
  fromBinary,
  SshHostsListResponseSchema,
  SyncDeltaOp,
  type SyncDelta,
} from "@solir/protocol";
import { mapSshHostProfile } from "../clef/remoteMappers";
import { clearUnreadEntry } from "../state/orchestrationState";
import type { StaveState } from "../state/types";

type RemoteDeltaReducer = (state: StaveState, delta: SyncDelta) => Partial<StaveState>;

function applyRemoteSshUpdated(_state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const res = fromBinary(SshHostsListResponseSchema, delta.payload);
  return {
    sshHosts: res.hosts.map(mapSshHostProfile),
  };
}

function applyAttentionDismissed(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const res = fromBinary(AttentionAckResponseSchema, delta.payload);
  const sessionId = res.sessionId || delta.sessionId;
  if (!sessionId) return {};
  const nextDismissedAt = Number(res.dismissedAtUnixMs) || Number(delta.timestampUnixMs);
  const prevDismissedAt = state.dismissedAttentionAtMs[sessionId] ?? 0;
  if (prevDismissedAt > 0 && nextDismissedAt > 0 && nextDismissedAt < prevDismissedAt) {
    return {};
  }
  const nextUnread = clearUnreadEntry(state.unreadBySession, sessionId);
  if (nextDismissedAt <= prevDismissedAt) {
    if (nextUnread === state.unreadBySession) return {};
    return { unreadBySession: nextUnread };
  }
  return {
    unreadBySession: nextUnread,
    dismissedAttentionAtMs: {
      ...state.dismissedAttentionAtMs,
      [sessionId]: nextDismissedAt,
    },
  };
}

export const REMOTE_DELTA_REDUCERS: Readonly<Record<number, RemoteDeltaReducer>> = {
  [SyncDeltaOp.REMOTE_SSH_UPDATED]: applyRemoteSshUpdated,
  [SyncDeltaOp.ATTENTION_DISMISSED]: applyAttentionDismissed,
};
