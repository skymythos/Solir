import {
  AutomationRunHistoryRequestSchema,
  AutomationRunHistoryResponseSchema,
  ClefOp,
  HooksListRequestSchema,
  HooksListResponseSchema,
  HooksReloadRequestSchema,
  HooksTestRequestSchema,
  HooksTestResponseSchema,
  type AutomationRunHistorySummary,
  type AutomationRunRecordItem,
} from "@solir/protocol";
import {
  mapAutomationRunHistory,
  mapHookEntry,
  mapHookTestResult,
} from "../clef/extensibilityMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import { createExtensibilityImUpdaterHandlers } from "./extensibilityImHelpers";
import {
  createExtensibilityPluginHandlers,
  runWithExtensibilityLoading,
} from "./extensibilityPluginHelpers";
import {
  handleSessionImportApply,
  handleSessionImportPreview,
} from "./extensibilitySessionImportHelpers";
import type { ControllerContext } from "./types";

export type ExtensibilityHandlers = Pick<
  ParsedIntentRegistry,
  | "hooks.refresh"
  | "hooks.reload"
  | "hooks.test"
  | "automation.refreshHistory"
  | "plugins.refresh"
  | "plugins.install"
  | "plugins.update"
  | "plugins.toggle"
  | "plugins.remove"
  | "plugins.configure"
  | "plugins.testConnection"
  | "plugins.reconnect"
  | "plugins.action"
  | "plugins.runAction"
  | "configImport.preview"
  | "configImport.apply"
  | "sessionImport.preview"
  | "sessionImport.apply"
  | "im.channelsList"
  | "im.channelUpsert"
  | "im.channelToggle"
  | "im.channelDelete"
  | "updater.check"
  | "updater.stage"
>;

function mergeRunHistory(
  prev: Readonly<Record<string, AutomationRunHistorySummary>>,
  automationId: string | undefined,
  summary: AutomationRunHistorySummary
): Readonly<Record<string, AutomationRunHistorySummary>> {
  if (automationId) {
    return { ...prev, [automationId]: summary };
  }
  const grouped: Record<string, AutomationRunRecordItem[]> = {};
  for (const run of summary.runs) {
    if (!run.automationId) continue;
    const list = grouped[run.automationId] ?? [];
    list.push(run);
    grouped[run.automationId] = list;
  }
  const next: Record<string, AutomationRunHistorySummary> = { ...prev };
  for (const [id, runs] of Object.entries(grouped)) {
    next[id] = {
      runs,
      wakeSettleUntilUnixMs: summary.wakeSettleUntilUnixMs,
      activeRuns: summary.activeRuns,
    };
  }
  return next;
}

async function handleHooksRefresh(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"hooks.refresh">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to load hooks", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.HOOKS_LIST,
      reqSchema: HooksListRequestSchema,
      reqInit: { projectId: intent.projectId ?? "" },
      resSchema: HooksListResponseSchema,
    });
    ctx.store.setState({
      hooks: res.hooks.map(mapHookEntry),
      hooksConfigPath: res.configPath,
    });
  });
}

async function handleHooksReload(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"hooks.reload">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to reload hooks", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.HOOKS_RELOAD,
      reqSchema: HooksReloadRequestSchema,
      reqInit: { projectId: intent.projectId ?? "" },
      resSchema: HooksListResponseSchema,
    });
    ctx.store.setState({
      hooks: res.hooks.map(mapHookEntry),
      hooksConfigPath: res.configPath,
    });
    ctx.showToast("Hooks reloaded");
  });
}

async function handleHooksTest(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"hooks.test">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to test hook", async () => {
    const result = mapHookTestResult(
      await ctx.clef.call({
        op: ClefOp.HOOKS_TEST,
        reqSchema: HooksTestRequestSchema,
        reqInit: {
          hookId: intent.hookId,
          projectId: intent.projectId ?? "",
          sampleInputJson: intent.sampleInputJson ?? "",
        },
        resSchema: HooksTestResponseSchema,
      })
    );
    const hookId = result.hookId || intent.hookId;
    ctx.store.setState((s) => ({
      hookTestResults: { ...s.hookTestResults, [hookId]: result },
    }));
    if (result.blockedUntrusted) {
      ctx.showToast("Hook blocked: untrusted or modified");
      return;
    }
    if (result.executed && result.exitCode === 0) {
      ctx.showToast("Hook test passed");
      return;
    }
    ctx.showToast(`Hook test exited with code ${result.exitCode}`);
  });
}

async function handleAutomationRefreshHistory(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"automation.refreshHistory">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to load automation run history", async () => {
    const summary = mapAutomationRunHistory(
      await ctx.clef.call({
        op: ClefOp.AUTOMATIONS_RUN_HISTORY,
        reqSchema: AutomationRunHistoryRequestSchema,
        reqInit: {
          automationId: intent.automationId ?? "",
          limit: intent.limit,
        },
        resSchema: AutomationRunHistoryResponseSchema,
      })
    );
    ctx.store.setState((s) => ({
      automationRunHistory: mergeRunHistory(s.automationRunHistory, intent.automationId, summary),
      automationWakeSettleUntilMs: summary.wakeSettleUntilUnixMs,
      automationActiveRuns: summary.activeRuns,
    }));
  });
}

export function createExtensibilityHandlers(ctx: ControllerContext): ExtensibilityHandlers {
  return {
    "hooks.refresh": (intent) => handleHooksRefresh(ctx, intent),
    "hooks.reload": (intent) => handleHooksReload(ctx, intent),
    "hooks.test": (intent) => handleHooksTest(ctx, intent),
    "automation.refreshHistory": (intent) => handleAutomationRefreshHistory(ctx, intent),
    "sessionImport.preview": (intent) => handleSessionImportPreview(ctx, intent),
    "sessionImport.apply": (intent) => handleSessionImportApply(ctx, intent),
    ...createExtensibilityPluginHandlers(ctx),
    ...createExtensibilityImUpdaterHandlers(ctx),
  };
}
