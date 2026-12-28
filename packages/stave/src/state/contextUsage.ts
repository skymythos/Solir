import type { CLIRuntimeInfo, SessionContextUsage } from "@solir/protocol";
import { isAutomaticModel, runtimeModel, sessionRuntime } from "../types/runtimeModels";
import type { StaveState } from "./types";

const CLI_DEFAULT_WINDOWS: Readonly<Record<string, number>> = {
  claude: 200_000,
  codex: 400_000,
  agy: 1_048_576,
  gemini: 1_048_576,
  qwen: 262_144,
  pi: 200_000,
  dsh: 1_048_576,
  opencode: 200_000,
  grok: 131_072,
};

const MODEL_WINDOW_RULES: ReadonlyArray<{
  readonly tokens: readonly string[];
  readonly window: number;
}> = [
  { tokens: ["gemini", "gemma"], window: 1_048_576 },
  { tokens: ["codex", "gpt-5"], window: 400_000 },
  { tokens: ["claude"], window: 200_000 },
  { tokens: ["qwen"], window: 262_144 },
  { tokens: ["deepseek-v4"], window: 1_048_576 },
  { tokens: ["deepseek", "grok"], window: 131_072 },
];

function inferModelWindow(cliId: string, modelId: string): number {
  const lower = modelId.trim().toLowerCase();
  const rule = MODEL_WINDOW_RULES.find((r) => r.tokens.some((tok) => lower.includes(tok)));
  if (rule) return rule.window;
  return CLI_DEFAULT_WINDOWS[cliId.trim().toLowerCase()] ?? 200_000;
}

function findMaasContextWindow(
  state: StaveState,
  cliInfo: CLIRuntimeInfo | undefined,
  modelId: string
): number {
  const provId = cliInfo?.providerId;
  if (!provId || !modelId) return 0;
  const prov = state.maas.providers.find((p) => p.id === provId);
  const found = prov?.models.find((m) => m.id === modelId);
  if (found && found.contextWindow > 0) return found.contextWindow;
  return 0;
}

export function resolveContextWindowLimit(
  state: StaveState,
  cliInfo: CLIRuntimeInfo | undefined,
  cliId: string,
  modelId: string
): number {
  const perModel = cliInfo?.modelContextWindows?.[modelId];
  if (perModel && perModel > 0) return perModel;
  const maasWin = findMaasContextWindow(state, cliInfo, modelId);
  if (maasWin > 0) return maasWin;
  if (
    isAutomaticModel(modelId) &&
    cliInfo?.defaultContextWindow &&
    cliInfo.defaultContextWindow > 0
  ) {
    return cliInfo.defaultContextWindow;
  }
  return inferModelWindow(cliId, modelId);
}

function estimateTokensFromChars(chars: number): number {
  if (chars <= 0) return 0;
  return Math.ceil(chars / 3.5);
}

function estimateSessionTokens(state: StaveState): number {
  const ids = state.blockIdsBySession[state.activeSessionId] ?? [];
  let charCount = 0;
  for (const id of ids) {
    const blk = state.blocksById[id];
    if (!blk) continue;
    charCount += blk.content.length + (blk.title?.length ?? 0);
  }
  const baseOverhead =
    state.composerMountedSkills.length * 450 + state.composerMountedMcps.length * 350;
  const attachmentOverhead = state.composerAttachments.length * 1024;
  return estimateTokensFromChars(charCount) + baseOverhead + attachmentOverhead;
}

function pickReportedWindow(
  reportedWindow: number,
  reportedModel: string,
  activeModel: string,
  resolvedWindow: number
): number {
  if (reportedWindow > 0 && (isAutomaticModel(activeModel) || reportedModel === activeModel)) {
    return reportedWindow;
  }
  return resolvedWindow;
}

const derivedUsageCache = new WeakMap<StaveState, SessionContextUsage>();

function computeSessionContextUsage(state: StaveState): SessionContextUsage {
  const cliInfo = sessionRuntime(
    state.clis.find((c) => c.id === state.selectedCli),
    state.sessions.find((s) => s.id === state.activeSessionId),
    state.selectedModel
  );
  const activeModel = runtimeModel(cliInfo, state.selectedModel);
  const resolvedWindow = resolveContextWindowLimit(state, cliInfo, state.selectedCli, activeModel);
  const reported = state.usageBySession[state.activeSessionId];
  if (reported && reported.cli === state.selectedCli && reported.usedTokens > 0) {
    const reportedWindow = pickReportedWindow(
      reported.contextWindow,
      reported.model,
      activeModel,
      resolvedWindow
    );
    return {
      ...reported,
      model: reported.model || activeModel,
      contextWindow: reportedWindow,
    };
  }
  const estimated = estimateSessionTokens(state);
  return {
    cli: state.selectedCli,
    model: activeModel,
    inputTokens: estimated,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    usedTokens: estimated,
    contextWindow: resolvedWindow,
    costUsd: 0,
    source: "estimated",
  };
}

export function deriveSessionContextUsage(state: StaveState): SessionContextUsage {
  const cached = derivedUsageCache.get(state);
  if (cached) return cached;
  const computed = computeSessionContextUsage(state);
  derivedUsageCache.set(state, computed);
  return computed;
}
