import type { CLIRuntimeInfo } from "@solir/protocol";
import type { StaveState } from "../state/types";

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

function resolveSelectedModelAndEffort(
  cliEntry: CLIRuntimeInfo | undefined,
  preferredModel: string | undefined,
  preferredEffort: string | undefined
): Pick<CliSelectionPatch, "selectedModel" | "selectedEffort"> {
  const trimmedModel = (preferredModel ?? "").trim();
  const trimmedEffort = (preferredEffort ?? "").trim().toLowerCase();
  if (trimmedModel) {
    let selectedEffort = "";
    if (trimmedEffort) {
      selectedEffort = resolveEffortForModel(cliEntry, trimmedModel, trimmedEffort);
    }
    return { selectedModel: trimmedModel, selectedEffort };
  }
  const selectedModel = cliEntry?.defaultModel ?? "";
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

type SessionCliLockSlice = Pick<
  StaveState,
  | "activeProjectId"
  | "projects"
  | "activeSessionId"
  | "sessions"
  | "blockIdsBySession"
  | "cliLockedBySession"
>;

function matchesProjectMainSession(
  project: SessionCliLockSlice["projects"][number],
  sessions: SessionCliLockSlice["sessions"],
  activeSessionId: string
): boolean {
  if (!activeSessionId) return true;
  if (project.mainSessionId) {
    return activeSessionId === project.mainSessionId;
  }
  const session = sessions.find((s) => s.id === activeSessionId);
  if (!session) return true;
  return !session.parentSessionId && session.worktreeMode !== "worktree";
}

function isProjectMainSessionCliLocked(state: SessionCliLockSlice): boolean {
  if (!state.activeProjectId) return false;
  const project = state.projects.find((p) => p.id === state.activeProjectId);
  if (!project) return false;
  const coord = project.coordinatorCli.trim().toLowerCase();
  if (!coord || coord === "auto") return false;
  return matchesProjectMainSession(project, state.sessions, state.activeSessionId);
}

export function isSessionCliLocked(state: SessionCliLockSlice): boolean {
  if (isProjectMainSessionCliLocked(state)) return true;
  const sid = state.activeSessionId;
  if (!sid) return false;
  if (state.cliLockedBySession[sid]) return true;
  const blocks = state.blockIdsBySession[sid];
  if (blocks && blocks.length > 0) return true;
  const session = state.sessions.find((s) => s.id === sid);
  return Boolean(session && session.eventCount > 0);
}
