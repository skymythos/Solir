import type {
  AutomationRunHistorySummary,
  ConfigImportApplySummary,
  ConfigImportPreviewSummary,
  HookEntryItem,
  HookTestResultItem,
  PluginActionResultItem,
  PluginEntryItem,
  PluginTestConnectionResultItem,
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
  readonly configImportPreview: ConfigImportPreviewSummary | null;
  readonly configImportLastApply: ConfigImportApplySummary | null;
  readonly extensibilityLoading: boolean;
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
  configImportPreview: null,
  configImportLastApply: null,
  extensibilityLoading: false,
};
