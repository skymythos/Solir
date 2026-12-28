import {
  nativeCodex,
  defaultModelEffort,
  sessionRuntime,
  isAutomaticModel,
  isModelSelectionAvailable,
  modelAvailable,
  resolveEffortForModel,
} from "../types/runtimeModels";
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

export function acceptsComposerSelection(
  state: StaveState,
  target: SessionSummary,
  selection: CliSelectionPatch
) {
  if (target.cli !== selection.selectedCli) return false;
  return modelAvailable(state, target.id, target.cli, {
    model: selection.selectedModel,
    effort: selection.selectedEffort,
  });
}

function resolveAutoCliId(clis: readonly CLIRuntimeInfo[]): string {
  const ready = clis.find((c) => c.found && c.enabled);
  if (ready) return ready.id;
  const enabled = clis.find((c) => c.enabled);
  if (enabled) return enabled.id;
  return clis[0]?.id ?? "claude";
}

function resolveSelectedModelAndEffort(
  cliEntry: CLIRuntimeInfo | undefined,
  preferredModel: string | undefined,
  preferredEffort: string | undefined
): Pick<CliSelectionPatch, "selectedModel" | "selectedEffort"> {
  const selectedModel = preferredModel?.trim() ?? "";
  const selectedEffort = preferredEffort?.trim().toLowerCase() ?? "";
  if (selectedModel || selectedEffort || !cliEntry) return { selectedModel, selectedEffort };
  if (nativeCodex(cliEntry)) return { selectedModel, selectedEffort };
  return {
    selectedModel: cliEntry.defaultModel,
    selectedEffort: defaultModelEffort(cliEntry, cliEntry.defaultModel),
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

function keepDraftRuntime(state: StaveState, clis = state.clis) {
  return Boolean(
    state.composerTargetEnv !== "local" ||
    state.composerDraft ||
    state.composerQuote ||
    state.composerReferences.length ||
    state.composerAttachments.length ||
    state.draftCreationKey ||
    isSessionCliLocked(state) ||
    clis.some((c) => c.id === state.selectedCli && c.enabled && c.found)
  );
}

export function resolveBootstrapCliPatch(
  parsed: Pick<StaveState, "clis" | "sessions" | "projects">,
  current: StaveState,
  sessionId: string,
  projectId: string | null
): Partial<CliSelectionPatch> {
  const same = sessionId === current.activeSessionId && projectId === current.activeProjectId;
  if (same && current.runtimeMode === "live" && keepDraftRuntime(current, parsed.clis)) return {};
  const session = parsed.sessions.find((s) => s.id === sessionId);
  if (session?.cli) return resolveCliSelection(parsed.clis, session.cli, session) ?? {};
  if (parsed.clis.length === 0) return {};
  const cli = newDraftRuntime({ ...parsed, selectedCli: current.selectedCli }, projectId);
  return resolveCliSelection(parsed.clis, cli) ?? {};
}

export function resolveDraftSelection(state: StaveState, requested?: string) {
  if (requested) return resolveCliSelection(state.clis, requested);
  if (keepDraftRuntime(state)) return null;
  return resolveCliSelection(state.clis, newDraftRuntime(state, state.activeProjectId));
}

type ModelChoice =
  | { readonly kind: "nav.setModel"; readonly model: string }
  | { readonly kind: "nav.setEffort"; readonly effort: string };

export function nextModelSelection(
  state: Pick<
    StaveState,
    "selectedModel" | "selectedCli" | "selectedEffort" | "activeSessionId" | "sessions" | "clis"
  >,
  intent: ModelChoice
) {
  let model = state.selectedModel;
  if (intent.kind === "nav.setModel") model = intent.model;
  const session = state.sessions.find((s) => s.id === state.activeSessionId);
  const cliEntry = sessionRuntime(
    state.clis.find((c) => c.id === state.selectedCli),
    session,
    model
  );
  let effort = "";
  if (intent.kind === "nav.setEffort") effort = intent.effort;
  if (intent.kind === "nav.setModel" && !isAutomaticModel(model))
    effort = resolveEffortForModel(cliEntry, model, state.selectedEffort);
  if (!isModelSelectionAvailable(cliEntry, model, effort)) return;
  return { selectedModel: model, selectedEffort: effort };
}
