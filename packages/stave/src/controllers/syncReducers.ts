import { visibleSideChatId, matchesWorkspace } from "../state/sessionView";
import { applyWorkspaceRemoval, projectUpdated } from "./sessionPurgeState";
import {
  ApprovalRecordSchema,
  ConnectorSnapshotSchema,
  fromBinary,
  ItemDeltaSchema,
  ListAutomationsResponseSchema,
  ListProfilesResponseSchema,
  ListToolsResponseSchema,
  LocaleSettingsSchema,
  ProjectDiffResponseSchema,
  ProjectSchema,
  SandboxSettingsSchema,
  WorkspaceRemovalSchema,
  StreamBlockSchema,
  SyncDeltaOp,
  ToolLogDeltaSchema,
  type SyncDelta,
} from "@solir/protocol";
import { assertInv08StateSafety } from "../state/causalEnvelope";
import { evictPassiveSessionBlocks, touchLruOrder } from "../state/sessionHydration";
import { upsertSessionBlockDescriptor } from "../state/blockDescriptors";
import type { AuthoritativeApprovalRecord } from "../state/approvals";
import type { StaveState } from "../state/types";
import { mapAgentProfile, mapAutomation, mapDiffFile } from "../clef/catalogMappers";
import { mapConnectorSnapshot } from "../clef/connectorMappers";
import { mapApprovalRecord, mapProject, mapSandboxSettings, mapStreamBlock } from "../clef/mappers";
import { discoveryPatch } from "../clef/discoveryInventory";
import { EXTENSIBILITY_DELTA_REDUCERS } from "./syncExtensibilityReducers";
import { ORCHESTRATION_DELTA_REDUCERS } from "./syncOrchestrationReducers";
import { REMOTE_DELTA_REDUCERS } from "./syncRemoteReducers";
import {
  applyRateLimitHit,
  applySessionReverted,
  applyTurnCompleted,
  applyTurnStarted,
  applyUsageUpdated,
  updateSessionStreaming,
  applySessionUpdated,
  runOpen,
} from "./syncTurnReducers";
import { commitCompletedBlock, reconcileUserBlock } from "./userBlockReconcile";

const logCapacity = 200;

export { updateSessionStreaming };

type DeltaReducer = (state: StaveState, delta: SyncDelta) => Partial<StaveState>;

function appendUniqueBlockId(ids: readonly string[], id: string): readonly string[] {
  if (ids.includes(id)) return ids;
  return [...ids, id];
}

function nextUnreadForBlock(
  state: StaveState,
  sessionId: string,
  isNewBlock: boolean
): Readonly<Record<string, number>> {
  if (!isNewBlock || sessionId === state.activeSessionId || sessionId === visibleSideChatId(state))
    return state.unreadBySession;
  return {
    ...state.unreadBySession,
    [sessionId]: (state.unreadBySession[sessionId] ?? 0) + 1,
  };
}

function applyItemStarted(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const block = mapStreamBlock(fromBinary(StreamBlockSchema, delta.payload));
  assertInv08StateSafety(block);
  const existing = state.blockIdsBySession[block.sessionId] ?? [];
  const isNew = !existing.includes(block.id);
  const unreadBySession = nextUnreadForBlock(state, block.sessionId, isNew);
  const streamingPatch = startedBlockPatch(state, block);
  if (!streamingPatch) return {};
  const isLoaded = Boolean(state.loadedSessionIds[block.sessionId]);
  if (
    !isLoaded &&
    block.sessionId !== state.activeSessionId &&
    block.sessionId !== visibleSideChatId(state)
  ) {
    return { ...streamingPatch, unreadBySession };
  }
  const nextIds = appendUniqueBlockId(existing, block.id);
  let nextLruOrder = state.sessionBlockLruOrder;
  if (block.sessionId === state.activeSessionId) {
    nextLruOrder = touchLruOrder(state.sessionBlockLruOrder, block.sessionId);
  }
  const intermediate: StaveState = {
    ...state,
    blocksById: { ...state.blocksById, [block.id]: block },
    blockIdsBySession: { ...state.blockIdsBySession, [block.sessionId]: nextIds },
    blockDescriptorsBySession: upsertSessionBlockDescriptor(
      state.blockDescriptorsBySession,
      block.sessionId,
      block
    ),
    loadedSessionIds: { ...state.loadedSessionIds, [block.sessionId]: true },
    sessionBlockLruOrder: nextLruOrder,
  };
  let touchedSessionId: string | undefined;
  if (block.sessionId === state.activeSessionId) {
    touchedSessionId = block.sessionId;
  }
  return {
    ...streamingPatch,
    unreadBySession,
    ...evictPassiveSessionBlocks(intermediate, touchedSessionId),
  };
}

function applyItemDelta(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const item = fromBinary(ItemDeltaSchema, delta.payload);
  const prev = state.blocksById[item.blockId];
  if (!prev || prev.sessionId !== item.sessionId) return {};
  const run = state.sessions.find((s) => s.id === item.sessionId)?.latestRun;
  if (run && prev.meta?.turnId && (prev.meta.turnId !== run.runId || !runOpen(run.status)))
    return {};
  const updated = { ...prev, content: prev.content + item.delta, streaming: true };
  assertInv08StateSafety(updated);
  return { blocksById: { ...state.blocksById, [item.blockId]: updated } };
}

function applyItemCompleted(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const block = mapStreamBlock(fromBinary(StreamBlockSchema, delta.payload));
  assertInv08StateSafety(block);
  const isLoaded = Boolean(state.loadedSessionIds[block.sessionId]);
  const hasBlock = Boolean(state.blocksById[block.id]);
  if (
    !hasBlock &&
    !isLoaded &&
    block.sessionId !== state.activeSessionId &&
    block.sessionId !== visibleSideChatId(state)
  ) {
    return {};
  }
  const existing = state.blockIdsBySession[block.sessionId] ?? [];
  const { optimisticId, block: completed } = reconcileUserBlock(state.blocksById, block);
  const isNew = !optimisticId && !existing.includes(block.id);
  const unreadBySession = nextUnreadForBlock(state, block.sessionId, isNew);
  let nextLruOrder = state.sessionBlockLruOrder;
  let touchedSessionId: string | undefined;
  if (block.sessionId === state.activeSessionId) {
    nextLruOrder = touchLruOrder(state.sessionBlockLruOrder, block.sessionId);
    touchedSessionId = block.sessionId;
  }
  const committed = commitCompletedBlock(
    state,
    existing,
    { ...completed, streaming: false },
    optimisticId
  );
  const intermediate: StaveState = {
    ...state,
    ...committed,
    sessionBlockLruOrder: nextLruOrder,
  };
  return {
    unreadBySession,
    ...evictPassiveSessionBlocks(intermediate, touchedSessionId),
  };
}

function applyApprovalUpdated(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const mapped = mapApprovalRecord(fromBinary(ApprovalRecordSchema, delta.payload));
  const record: AuthoritativeApprovalRecord = { ...mapped, submitting: false };
  const approvalsById = { ...state.approvalsById, [record.id]: record };
  if (record.status !== "pending" && state.activeApprovalModalId === record.id)
    return { approvalsById, activeApprovalModalId: null };
  return { approvalsById };
}

function applyDiffUpdated(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const res = fromBinary(ProjectDiffResponseSchema, delta.payload);
  if (!matchesWorkspace(state, res.projectId, delta.sessionId)) return {};
  return { diffs: res.files.map(mapDiffFile) };
}

function applyProjectUpdated(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const proj = mapProject(fromBinary(ProjectSchema, delta.payload));
  return projectUpdated(state, proj);
}

function applyToolLog(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const log = fromBinary(ToolLogDeltaSchema, delta.payload);
  if (!log.line) return {};
  const prev = state.toolInstallLogs[log.toolId] ?? [];
  const next = [...prev.slice(-(logCapacity - 1)), log.line];
  return { toolInstallLogs: { ...state.toolInstallLogs, [log.toolId]: next } };
}

export const DELTA_REDUCERS: Readonly<Record<number, DeltaReducer>> = {
  [SyncDeltaOp.TURN_STARTED]: applyTurnStarted,
  [SyncDeltaOp.ITEM_STARTED]: applyItemStarted,
  [SyncDeltaOp.ITEM_DELTA]: applyItemDelta,
  [SyncDeltaOp.ITEM_COMPLETED]: applyItemCompleted,
  [SyncDeltaOp.TURN_COMPLETED]: applyTurnCompleted,
  [SyncDeltaOp.SESSION_REVERTED]: applySessionReverted,
  [SyncDeltaOp.RATE_LIMIT_HIT]: applyRateLimitHit,
  [SyncDeltaOp.USAGE_UPDATED]: applyUsageUpdated,
  [SyncDeltaOp.APPROVAL_UPDATED]: applyApprovalUpdated,
  [SyncDeltaOp.DIFF_UPDATED]: applyDiffUpdated,
  [SyncDeltaOp.SESSION_UPDATED]: applySessionUpdated,
  [SyncDeltaOp.WORKSPACE_ITEMS_REMOVED]: (state, delta) =>
    applyWorkspaceRemoval(state, fromBinary(WorkspaceRemovalSchema, delta.payload)),
  [SyncDeltaOp.PROJECT_UPDATED]: applyProjectUpdated,
  [SyncDeltaOp.SANDBOX_UPDATED]: (_s, d) => ({
    sandbox: mapSandboxSettings(fromBinary(SandboxSettingsSchema, d.payload)),
  }),
  [SyncDeltaOp.TOOL_UPDATED]: (s, d) => {
    const res = fromBinary(ListToolsResponseSchema, d.payload);
    return discoveryPatch(res)(s);
  },
  [SyncDeltaOp.TOOL_LOG]: applyToolLog,
  [SyncDeltaOp.LOCALE_UPDATED]: (s, d) => {
    const pref = fromBinary(LocaleSettingsSchema, d.payload);
    if (Number(pref.prefSeq) < s.localePrefSeq) return {};
    return { localePrefSeq: Number(pref.prefSeq) };
  },
  [SyncDeltaOp.PROFILES_UPDATED]: (_s, d) => ({
    employees: fromBinary(ListProfilesResponseSchema, d.payload).profiles.map(mapAgentProfile),
  }),
  [SyncDeltaOp.AUTOMATIONS_UPDATED]: (_s, d) => ({
    automations: fromBinary(ListAutomationsResponseSchema, d.payload).automations.map(
      mapAutomation
    ),
  }),
  [SyncDeltaOp.CONNECTOR_UPDATED]: (_s, d) => ({
    connector: mapConnectorSnapshot(fromBinary(ConnectorSnapshotSchema, d.payload)),
  }),
  ...ORCHESTRATION_DELTA_REDUCERS,
  ...EXTENSIBILITY_DELTA_REDUCERS,
  ...REMOTE_DELTA_REDUCERS,
};

function startedBlockPatch(state: StaveState, block: ReturnType<typeof mapStreamBlock>) {
  const run = state.sessions.find((s) => s.id === block.sessionId)?.latestRun;
  if (run && block.meta?.turnId && run.runId !== block.meta.turnId) return null;
  if (run && !runOpen(run.status)) return {};
  return updateSessionStreaming(state, block.sessionId, true);
}
