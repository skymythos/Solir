import type {
  AutomationRunHistorySummary,
  ConfigImportApplySummary,
  ConfigImportPreviewSummary,
  HookEntryItem,
  HookTestResultItem,
  PluginEntryItem,
} from "@solir/protocol";

export interface StaveExtensibilityState {
  readonly hooks: readonly HookEntryItem[];
  readonly hooksConfigPath: string;
  readonly hookTestResults: Readonly<Record<string, HookTestResultItem>>;
  readonly automationRunHistory: Readonly<Record<string, AutomationRunHistorySummary>>;
  readonly automationWakeSettleUntilMs: number;
  readonly automationActiveRuns: number;
  readonly plugins: readonly PluginEntryItem[];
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
  configImportPreview: null,
  configImportLastApply: null,
  extensibilityLoading: false,
};
