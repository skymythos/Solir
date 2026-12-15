import type {
  AutomationRunHistorySummary,
  ConfigImportApplySummary,
  ConfigImportPreviewSummary,
  ExternalSessionCandidateSummary,
  HookEntryItem,
  HookTestResultItem,
  ImChannelSummary,
  PluginActionResultItem,
  PluginActionResultSummary,
  PluginEntryItem,
  PluginTestConnectionResultItem,
  SessionImportApplyResult,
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
  readonly pluginTestResults: Readonly<Record<string, PluginTestConnectionResultItem>>;
  readonly pluginLastActionResult: PluginActionResultItem | null;
  readonly pluginActionResults: Readonly<Record<string, PluginActionResultSummary>>;
  readonly pluginActionBusyKey: string | null;
  readonly configImportPreview: ConfigImportPreviewSummary | null;
  readonly configImportLastApply: ConfigImportApplySummary | null;
  readonly sessionReverting: boolean;
  readonly externalSessionCandidates: readonly ExternalSessionCandidateSummary[];
  readonly externalSessionDiscoveryGranted: boolean;
  readonly externalSessionScanned: boolean;
  readonly externalSessionImportBusy: boolean;
  readonly lastSessionImportResult: SessionImportApplyResult | null;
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
  pluginTestResults: {},
  pluginLastActionResult: null,
  pluginActionResults: {},
  pluginActionBusyKey: null,
  configImportPreview: null,
  configImportLastApply: null,
  sessionReverting: false,
  externalSessionCandidates: [],
  externalSessionDiscoveryGranted: false,
  externalSessionScanned: false,
  externalSessionImportBusy: false,
  lastSessionImportResult: null,
  extensibilityLoading: false,
  imChannels: [],
  imChannelsLoading: false,
  updaterStatus: null,
  updaterBusy: false,
};
