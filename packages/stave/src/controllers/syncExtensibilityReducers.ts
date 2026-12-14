import {
  AutomationRunRecordSchema,
  fromBinary,
  HooksListResponseSchema,
  PluginRunActionResponseSchema,
  PluginsListResponseSchema,
  SyncDeltaOp,
  type AutomationRunHistorySummary,
  type SyncDelta,
} from "@solir/protocol";
import {
  mapAutomationRunRecord,
  mapHookEntry,
  mapPluginActionResult,
  mapPluginEntry,
} from "../clef/extensibilityMappers";
import { pluginPanelResultKey } from "../state/extensibilityState";
import type { StaveState } from "../state/store";

const MAX_AUTOMATION_RUNS = 100;

type ExtensibilityDeltaReducer = (state: StaveState, delta: SyncDelta) => Partial<StaveState>;

function applyHooksUpdated(_state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const res = fromBinary(HooksListResponseSchema, delta.payload);
  return {
    hooks: res.hooks.map(mapHookEntry),
    hooksConfigPath: res.configPath,
  };
}

function applyPluginsUpdated(_state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const res = fromBinary(PluginsListResponseSchema, delta.payload);
  return {
    plugins: res.plugins.map(mapPluginEntry),
  };
}

function applyPluginActionResult(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const result = mapPluginActionResult(fromBinary(PluginRunActionResponseSchema, delta.payload));
  if (!result.pluginId || !result.panelId) return {};
  const key = pluginPanelResultKey(result.pluginId, result.panelId);
  return {
    pluginActionResults: {
      ...state.pluginActionResults,
      [key]: result,
    },
  };
}

function applyAutomationRunRecorded(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const record = mapAutomationRunRecord(fromBinary(AutomationRunRecordSchema, delta.payload));
  if (!record.automationId) return {};
  const existing = state.automationRunHistory[record.automationId];
  const prevRuns = existing?.runs ?? [];
  const deduped = prevRuns.filter((item) => item.runId !== record.runId);
  const nextSummary: AutomationRunHistorySummary = {
    runs: [record, ...deduped].slice(0, MAX_AUTOMATION_RUNS),
    wakeSettleUntilUnixMs: existing?.wakeSettleUntilUnixMs ?? state.automationWakeSettleUntilMs,
    activeRuns: existing?.activeRuns ?? state.automationActiveRuns,
  };
  return {
    automationRunHistory: {
      ...state.automationRunHistory,
      [record.automationId]: nextSummary,
    },
  };
}

export const EXTENSIBILITY_DELTA_REDUCERS: Readonly<Record<number, ExtensibilityDeltaReducer>> = {
  [SyncDeltaOp.HOOKS_UPDATED]: applyHooksUpdated,
  [SyncDeltaOp.PLUGINS_UPDATED]: applyPluginsUpdated,
  [SyncDeltaOp.PLUGIN_ACTION_RESULT]: applyPluginActionResult,
  [SyncDeltaOp.AUTOMATION_RUN_RECORDED]: applyAutomationRunRecorded,
};
