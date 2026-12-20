import type { CLIRuntimeInfo } from "@solir/protocol";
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

export function resolveCliSelection(
  clis: readonly CLIRuntimeInfo[],
  targetCli: string | undefined,
  preferredModel?: string,
  preferredEffort?: string
): CliSelectionPatch | null {
  const normalized = (targetCli ?? "").trim().toLowerCase();
  if (!normalized) return null;
  let nextCli = normalized;
  if (normalized === "auto") {
    nextCli = resolveAutoCliId(clis);
  }
  const cliEntry = clis.find((c) => c.id === nextCli);
  return {
    selectedCli: nextCli,
    ...resolveSelectedModelAndEffort(cliEntry, preferredModel, preferredEffort),
  };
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

export function newDraftRuntime(
  state: Pick<StaveState, "clis" | "projects" | "sessions" | "selectedCli">,
  projectId: string | null
) {
  const ready = state.clis.filter(
    (c) => c.found && c.enabled && ["claude", "codex", "agy"].includes(c.id)
  );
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
