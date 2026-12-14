import type {
  AutomationRunHistorySummary,
  ConfigImportApplySummary,
  ConfigImportPreviewSummary,
  HookEntryItem,
  HookTestResultItem,
  ImChannelSummary,
  PluginActionResultSummary,
  PluginEntryItem,
  UpdaterStatusSummary,
} from "@solir/protocol";

export interface StaveExtensibilityState {
  readonly hooks: readonly HookEntryItem[];
  readonly hooksConfigPath: string;
  readonly hookTestResults: Readonly<Record<string, HookTestResultItem>>;
  readonly automationRunHistory: Readonly<Record<string, AutomationRunHistorySummary>>;
  readonly automationWakeSettleUntilMs: number;
  readonly automationActiveRuns: number;
  readonly plugins: readonly PluginEntryItem[];
  readonly pluginActionResults: Readonly<Record<string, PluginActionResultSummary>>;
  readonly pluginActionBusyKey: string | null;
  readonly configImportPreview: ConfigImportPreviewSummary | null;
  readonly configImportLastApply: ConfigImportApplySummary | null;
  readonly extensibilityLoading: boolean;
  readonly imChannels: readonly ImChannelSummary[];
  readonly imChannelsLoading: boolean;
  readonly updaterStatus: UpdaterStatusSummary | null;
  readonly updaterBusy: boolean;
}

export function pluginPanelResultKey(pluginId: string, panelId: string): string {
  return `${pluginId}:${panelId}`;
}

export function pluginActionBusyKeyOf(pluginId: string, panelId: string, action: string): string {
  return `${pluginId}:${panelId}:${action}`;
}

export const INITIAL_EXTENSIBILITY_STATE: StaveExtensibilityState = {
  hooks: [],
  hooksConfigPath: "",
  hookTestResults: {},
  automationRunHistory: {},
  automationWakeSettleUntilMs: 0,
  automationActiveRuns: 0,
  plugins: [],
  pluginActionResults: {},
  pluginActionBusyKey: null,
  configImportPreview: null,
  configImportLastApply: null,
  extensibilityLoading: false,
  imChannels: [],
  imChannelsLoading: false,
  updaterStatus: null,
  updaterBusy: false,
};
