import {
  CapabilityMode,
  type CLIRuntimeInfo,
  type SessionSummary,
  type ToolEntrySummary,
} from "@solir/protocol";
import type { StaveState } from "./types";

export interface CliSelectionPatch {
  readonly selectedCli: string;
  readonly selectedModel: string;
  readonly selectedEffort: string;
}

function resolveAutoCliId(clis: readonly CLIRuntimeInfo[]): string {
  const ready = clis.find((c) => c.found && c.enabled);
  if (ready) return ready.id;
  const enabled = clis.find((c) => c.enabled);
  if (enabled) return enabled.id;
  return clis[0]?.id ?? "claude";
}

function supportedModel(cli: CLIRuntimeInfo | undefined, preferred?: string) {
  const model = preferred?.trim();
  if (!model) return "";
  if (model === "auto") return model;
  if (!cli?.models.length || cli.models.includes(model)) return model;
  return "";
}

function resolveSelectedModelAndEffort(
  cliEntry: CLIRuntimeInfo | undefined,
  preferredModel: string | undefined,
  preferredEffort: string | undefined
): Pick<CliSelectionPatch, "selectedModel" | "selectedEffort"> {
  const trimmedModel = supportedModel(cliEntry, preferredModel);
  const trimmedEffort = (preferredEffort ?? "").trim().toLowerCase();
  if (trimmedModel) {
    let selectedEffort = "";
    if (trimmedEffort) {
      selectedEffort = resolveEffortForModel(cliEntry, trimmedModel, trimmedEffort);
    }
    return { selectedModel: trimmedModel, selectedEffort };
  }
  const selectedModel = supportedModel(cliEntry, cliEntry?.defaultModel);
  let selectedEffort = cliEntry?.defaultEffort ?? "";
  if (trimmedEffort) {
    selectedEffort = resolveEffortForModel(cliEntry, selectedModel, trimmedEffort);
  }
  return { selectedModel, selectedEffort };
}

export function sessionRuntime(
  cli: CLIRuntimeInfo | undefined,
  session?: SessionSummary,
  model?: string
): CLIRuntimeInfo | undefined {
  if (!cli || !session || !matchesRuntime(cli, session)) return cli;
  const caps = session.agentCapabilities;
  if (!caps) return cli;
  return projectOptions(cli, caps, model || session.model, caps.currentModel || session.model);
}

function matchesRuntime(cli: CLIRuntimeInfo, session: SessionSummary) {
  return (
    cli.id === session.cli &&
    !session.archived &&
    !session.sshHostId &&
    session.executionEnv !== "remote"
  );
}

function projectOptions(
  cli: CLIRuntimeInfo,
  caps: NonNullable<SessionSummary["agentCapabilities"]>,
  selected?: string,
  current?: string
) {
  const models = (caps.models.length && caps.models) || cli.models;
  const effortMatches = matchesActiveModel(selected, current);
  const projected = { ...cli, models, defaultModel: caps.currentModel || cli.defaultModel };
  if (!effortMatches || !caps.effortLevels.length) return projected;
  return {
    ...projected,
    modelEffortLevels: {},
    effortLevels: caps.effortLevels,
    defaultEffort: caps.currentEffort || cli.defaultEffort,
  };
}

export function resolveCliSelection(
  clis: readonly CLIRuntimeInfo[],
  targetCli: string | undefined,
  session?: SessionSummary
): CliSelectionPatch | null {
  const normalized = (targetCli ?? "").trim().toLowerCase();
  if (!normalized) return null;
  let nextCli = normalized;
  if (normalized === "auto") {
    nextCli = resolveAutoCliId(clis);
  }
  const cliEntry = sessionRuntime(
    clis.find((c) => c.id === nextCli),
    session,
    session?.model
  );
  return {
    selectedCli: nextCli,
    ...resolveSelectedModelAndEffort(cliEntry, session?.model, session?.effort),
  };
}

export function isAutomaticModel(model?: string) {
  return !model || model === "auto";
}

export function matchesActiveModel(selected?: string, current?: string) {
  return !current || isAutomaticModel(selected) || current === selected;
}

export function runtimeModel(cli: CLIRuntimeInfo | undefined, selected: string): string {
  if (isAutomaticModel(selected)) return cli?.defaultModel || selected;
  return selected;
}

export function resolveModelEffortLevels(
  cliEntry: CLIRuntimeInfo | undefined,
  model: string
): readonly string[] {
  if (!cliEntry) return [];
  const activeModel = model || cliEntry.defaultModel;
  if (Object.hasOwn(cliEntry.modelEffortLevels, activeModel)) {
    return cliEntry.modelEffortLevels[activeModel] ?? [];
  }
  return cliEntry.effortLevels;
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

export function isSessionCliLocked(
  state: Pick<StaveState, "composerSending" | "composerReview">
): boolean {
  return state.composerSending || state.composerReview !== null;
}

const legacyRuntimes = ["claude", "codex", "agy"];

export function threadRuntimeIds(
  clis: readonly CLIRuntimeInfo[],
  tools: readonly ToolEntrySummary[] = []
) {
  const ids = new Set(legacyRuntimes);
  for (const cli of clis) {
    if (cli.capabilities?.streaming === CapabilityMode.NATIVE) ids.add(cli.id);
  }
  for (const tool of tools) {
    if (tool.capabilityTier === "tier1_acp" || tool.capabilityTier === "tier1_native")
      ids.add(tool.id);
  }
  return [...ids];
}

export function newDraftRuntime(
  state: Pick<StaveState, "clis" | "projects" | "sessions" | "selectedCli">,
  projectId: string | null
) {
  const ids = threadRuntimeIds(state.clis);
  const ready = state.clis.filter((c) => c.found && c.enabled && ids.includes(c.id));
  const hasTool = (id?: string) => ready.some((c) => c.id === id);
  const recent = state.sessions
    .filter(
      (s) =>
        (s.projectId ?? null) === projectId && s.eventCount > 0 && !s.archived && hasTool(s.cli)
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (recent) return recent.cli;
  const project = state.projects.find((p) => p.id === projectId);
  if (project && hasTool(project.coordinatorCli)) return project.coordinatorCli;
  if (hasTool(state.selectedCli)) return state.selectedCli;
  return ready[0]?.id ?? state.selectedCli;
}
