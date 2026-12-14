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
  SessionSchema,
  StreamBlockSchema,
  SyncDeltaOp,
  ToolLogDeltaSchema,
  WorkspaceTabsStateSchema,
  type SyncDelta,
} from "@solir/protocol";
import {
  assertInv08StateSafety,
  evictPassiveSessionBlocks,
  parseWorkspaceLayoutMode,
  touchLruOrder,
  upsertSessionBlockDescriptor,
  type AuthoritativeApprovalRecord,
  type StaveState,
} from "../state/store";
import {
  mapAgentProfile,
  mapAutomation,
  mapDiffFile,
  mapWorkspaceTab,
} from "../clef/catalogMappers";
import { mapConnectorSnapshot } from "../clef/connectorMappers";
import {
  mapApprovalRecord,
  mapProject,
  mapSandboxSettings,
  mapSession,
  mapStreamBlock,
  mapToolEntry,
} from "../clef/mappers";
import { syncClisFromTools } from "./toolsSync";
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
} from "./syncTurnReducers";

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
  if (!isNewBlock || sessionId === state.activeSessionId) return state.unreadBySession;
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
  const streamingPatch = updateSessionStreaming(state, block.sessionId, true);
  const isLoaded = Boolean(state.loadedSessionIds[block.sessionId]);
  if (!isLoaded && block.sessionId !== state.activeSessionId) {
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
  if (!prev) return {};
  const updated = { ...prev, content: prev.content + item.delta, streaming: true };
  assertInv08StateSafety(updated);
  return { blocksById: { ...state.blocksById, [item.blockId]: updated } };
}

function applyItemCompleted(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const block = mapStreamBlock(fromBinary(StreamBlockSchema, delta.payload));
  assertInv08StateSafety(block);
  const isLoaded = Boolean(state.loadedSessionIds[block.sessionId]);
  const hasBlock = Boolean(state.blocksById[block.id]);
  if (!hasBlock && !isLoaded && block.sessionId !== state.activeSessionId) {
    return {};
  }
  const existing = state.blockIdsBySession[block.sessionId] ?? [];
  const isNew = !existing.includes(block.id);
  const unreadBySession = nextUnreadForBlock(state, block.sessionId, isNew);
  const nextIds = appendUniqueBlockId(existing, block.id);
  let nextLruOrder = state.sessionBlockLruOrder;
  let touchedSessionId: string | undefined;
  if (block.sessionId === state.activeSessionId) {
    nextLruOrder = touchLruOrder(state.sessionBlockLruOrder, block.sessionId);
    touchedSessionId = block.sessionId;
  }
  const completedBlock = { ...block, streaming: false };
  const intermediate: StaveState = {
    ...state,
    blocksById: { ...state.blocksById, [block.id]: completedBlock },
    blockIdsBySession: { ...state.blockIdsBySession, [block.sessionId]: nextIds },
    blockDescriptorsBySession: upsertSessionBlockDescriptor(
      state.blockDescriptorsBySession,
      block.sessionId,
      completedBlock
    ),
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
  return { approvalsById: { ...state.approvalsById, [record.id]: record } };
}

function applyDiffUpdated(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const res = fromBinary(ProjectDiffResponseSchema, delta.payload);
  if (res.projectId && state.activeProjectId && res.projectId !== state.activeProjectId) {
    return {};
  }
  return { diffs: res.files.map(mapDiffFile) };
}

function applyWorkspaceTabsUpdated(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const tabsState = fromBinary(WorkspaceTabsStateSchema, delta.payload);
  const parsedMode = parseWorkspaceLayoutMode(tabsState.layoutMode);
  const nextMode = parsedMode ?? state.workspaceLayoutMode;
  return {
    workspaceTabs: tabsState.tabs.map(mapWorkspaceTab),
    activeWorkspaceTabId: tabsState.activeTabId,
    workspaceLayoutMode: nextMode,
    workbenchOpen: nextMode !== "chat",
  };
}

function applySessionUpdated(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const sess = mapSession(fromBinary(SessionSchema, delta.payload));
  const filtered = state.sessions.filter((s) => s.id !== sess.id);
  return { sessions: [sess, ...filtered] };
}

function applyProjectUpdated(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const proj = mapProject(fromBinary(ProjectSchema, delta.payload));
  const filtered = state.projects.filter((p) => p.id !== proj.id);
  return { projects: [proj, ...filtered] };
}

function applyToolLog(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const log = fromBinary(ToolLogDeltaSchema, delta.payload);
  if (!log.line) return {};
  const prev = state.toolInstallLogs[log.toolId] ?? [];
  const next = [...prev.slice(-199), log.line];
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
  [SyncDeltaOp.PROJECT_UPDATED]: applyProjectUpdated,
  [SyncDeltaOp.SANDBOX_UPDATED]: (_s, d) => ({
    sandbox: mapSandboxSettings(fromBinary(SandboxSettingsSchema, d.payload)),
  }),
  [SyncDeltaOp.TOOL_UPDATED]: (s, d) => {
    const res = fromBinary(ListToolsResponseSchema, d.payload);
    const tools = res.tools.map(mapToolEntry);
    return {
      tools,
      miseDetected: res.miseDetected,
      clis: syncClisFromTools(s.clis, tools),
    };
  },
  [SyncDeltaOp.TOOL_LOG]: applyToolLog,
  [SyncDeltaOp.LOCALE_UPDATED]: (s, d) => {
    const pref = fromBinary(LocaleSettingsSchema, d.payload);
    if (Number(pref.prefSeq) < s.localePrefSeq) return {};
    return { localePrefSeq: Number(pref.prefSeq) };
  },
  [SyncDeltaOp.WORKSPACE_TABS_UPDATED]: applyWorkspaceTabsUpdated,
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
