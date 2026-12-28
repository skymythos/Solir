import type { CLIRuntimeInfo, SessionSummary } from "@solir/protocol";
import type { ThreadModel } from "./threadPanel";

export function nativeCodex(cli: CLIRuntimeInfo) {
  return cli.id === "codex" && cli.mode !== "maas";
}

export function sessionRuntime(
  cli: CLIRuntimeInfo | undefined,
  session?: SessionSummary,
  model?: string
): CLIRuntimeInfo | undefined {
  if (!cli || cli.mode === "maas" || !session || !matchesRuntime(cli, session)) return cli;
  const caps = session.agentCapabilities;
  if (!caps) return cli;
  if (caps.modelOptions.length) return projectModelOptions(cli, caps, model ?? session.model);
  return projectOptions(cli, caps, model ?? session.model, caps.currentModel || session.model);
}

function matchesRuntime(cli: CLIRuntimeInfo, session: SessionSummary) {
  return (
    cli.id === session.cli &&
    !session.archived &&
    !session.sshHostId &&
    session.executionEnv !== "remote"
  );
}

function projectModelOptions(
  cli: CLIRuntimeInfo,
  caps: NonNullable<SessionSummary["agentCapabilities"]>,
  selected?: string
): CLIRuntimeInfo {
  const options = new Map(caps.modelOptions.map((option) => [option.model, option]));
  const defaultModel = caps.currentModel || cli.defaultModel;
  const projected = {
    ...cli,
    capabilities: caps,
    models: [...options.keys()],
    defaultModel: (!nativeCodex(cli) && options.has(defaultModel) && defaultModel) || "",
    modelEffortLevels: Object.fromEntries(
      caps.modelOptions.map((option) => [option.model, option.effortLevels])
    ),
  };
  const active = options.get(runtimeModel(projected, selected ?? ""));
  return {
    ...projected,
    effortLevels: active?.effortLevels ?? [],
    defaultEffort: active?.defaultEffort ?? "",
  };
}

function projectOptions(
  cli: CLIRuntimeInfo,
  caps: NonNullable<SessionSummary["agentCapabilities"]>,
  selected?: string,
  current?: string
) {
  const models = (caps.models.length && caps.models) || cli.models;
  const effortMatches = matchesActiveModel(selected, current);
  const projected = {
    ...cli,
    capabilities: caps,
    models,
    defaultModel: caps.currentModel || cli.defaultModel,
  };
  if (!caps.effortLevels.length) return projected;
  const modelEffortLevels = Object.fromEntries(
    models.map((id) => {
      if (matchesActiveModel(id, current)) return [id, caps.effortLevels];
      return [id, resolveModelEffortLevels(cli, id)];
    })
  );
  if (!effortMatches) return { ...projected, modelEffortLevels };
  return {
    ...projected,
    modelEffortLevels,
    effortLevels: caps.effortLevels,
    defaultEffort: caps.currentEffort || cli.defaultEffort,
  };
}

export function isAutomaticModel(model?: string) {
  return !model || model === "auto";
}

export function matchesActiveModel(selected?: string, current?: string) {
  return !current || isAutomaticModel(selected) || current === selected;
}

export function runtimeModel(cli: CLIRuntimeInfo | undefined, selected: string): string {
  if (cli && nativeCodex(cli) && isAutomaticModel(selected)) return selected;
  if (isAutomaticModel(selected)) return cli?.defaultModel || selected;
  return selected;
}

export function resolveModelEffortLevels(
  cliEntry: CLIRuntimeInfo | undefined,
  model: string
): readonly string[] {
  if (!cliEntry) return [];
  if (nativeCodex(cliEntry) && isAutomaticModel(model)) return [];
  const activeModel = runtimeModel(cliEntry, model);
  if (Object.hasOwn(cliEntry.modelEffortLevels, activeModel)) {
    return cliEntry.modelEffortLevels[activeModel] ?? [];
  }
  if (cliEntry.mode !== "maas" && cliEntry.capabilities?.modelOptions.length) return [];
  return cliEntry.effortLevels;
}

export function defaultModelEffort(cli: CLIRuntimeInfo, model: string): string {
  if (!isModelSelectionAvailable(cli, model, "")) return "";
  const activeModel = runtimeModel(cli, model);
  let fallback = cli.defaultEffort;
  const options = cli.capabilities?.modelOptions;
  if (cli.mode !== "maas" && options?.length) {
    fallback = options.find((option) => option.model === activeModel)?.defaultEffort ?? "";
  }
  return resolveEffortForModel(cli, activeModel, fallback);
}

export function isModelSelectionAvailable(
  cli: CLIRuntimeInfo | undefined,
  model: string,
  effort: string
): boolean {
  if (!cli) return true;
  if (!isAutomaticModel(model) && cli.models.length && !cli.models.includes(model)) return false;
  if (!effort) return true;
  if (!cli.models.length && !cli.effortLevels.length && !Object.keys(cli.modelEffortLevels).length)
    return true;
  return resolveEffortForModel(cli, model, effort) === effort;
}

export function resolveEffortForModel(
  cliEntry: CLIRuntimeInfo | undefined,
  model: string,
  currentEffort: string
): string {
  const allowed = resolveModelEffortLevels(cliEntry, model);
  if (allowed.length === 0) return "";
  if (currentEffort && allowed.includes(currentEffort)) return currentEffort;
  return "";
}

export function modelAvailable(
  state: { readonly sessions: readonly SessionSummary[]; readonly clis: readonly CLIRuntimeInfo[] },
  sessionId: string,
  cli: string,
  selection: ThreadModel
) {
  const tool = state.clis.find((c) => c.id === cli);
  const session = state.sessions.find((s) => s.id === sessionId);
  if (!session?.sshHostId && session?.executionEnv !== "remote" && state.clis.length) {
    if (!tool?.enabled || !tool.found) return false;
  }
  return isModelSelectionAvailable(
    sessionRuntime(tool, session, selection.model),
    selection.model,
    selection.effort
  );
}

interface ActiveModel {
  readonly activeSessionId: string;
  readonly selectedModel: string;
  readonly selectedEffort: string;
}

export function revisionSelection(
  view: ActiveModel & { readonly selectedCli: string },
  session: Pick<SessionSummary, "id" | "cli" | "model" | "effort">,
  item?: {
    readonly sessionId: string;
    readonly toolId: string;
    readonly retrySelection?: ThreadModel;
  }
): ThreadModel {
  if (view.activeSessionId !== session.id || view.selectedCli !== session.cli)
    return { model: session.model ?? "", effort: session.effort ?? "" };
  if (item?.retrySelection && item.sessionId === session.id && item.toolId === session.cli)
    return item.retrySelection;
  return { model: view.selectedModel, effort: view.selectedEffort };
}

export function matchesRunningModel(
  state: ActiveModel & { readonly sessions: readonly SessionSummary[] }
) {
  const run = state.sessions.find((s) => s.id === state.activeSessionId)?.latestRun;
  if (!run) return true;
  if (run.effort !== state.selectedEffort) return false;
  if (run.model === state.selectedModel) return true;
  return (
    run.toolId === "codex" && isAutomaticModel(run.model) && isAutomaticModel(state.selectedModel)
  );
}
