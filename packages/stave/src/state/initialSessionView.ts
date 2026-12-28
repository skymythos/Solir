import { localProjectMain } from "../types/threadPanel";
import { resolveCliSelection, newDraftRuntime } from "./cliSelection";
import { initialDrafts } from "./initialDefaults";
import type { SessionSummary } from "@solir/protocol";
import type { PanelLayout, SessionView } from "./viewTypes";
import type { StaveState } from "./types";
function initialMode(state: StaveState, session?: SessionSummary) {
  if (!state.activeProjectId) return "discuss";
  if (session && session.id === localProjectMain(state)?.id) return "propose";
  if (session?.worktreePath) return "write";
  return "read";
}

function viewRuntime(state: StaveState, session?: SessionSummary) {
  if (session) return resolveCliSelection(state.clis, session.cli, session);
  return resolveCliSelection(state.clis, newDraftRuntime(state, state.activeProjectId));
}

function viewEnvironment(next: StaveState, target?: SessionSummary) {
  return {
    composerTargetEnv: target?.executionEnv ?? "local",
    composerTargetSshHostId: target?.sshHostId ?? "",
    composerTargetClusterId: target?.clusterId || next.connector.activeClusterId,
  } as const;
}
export function initialSessionView(
  next: StaveState,
  panel: PanelLayout,
  target: SessionSummary | undefined
): SessionView {
  return {
    ...panel,
    pullRequest: undefined,
    goalBusy: false,
    ideEnabled: false,
    notes: undefined,
    goalSheet: undefined,
    fullComposerCollapsed: false,
    closedTabUndoStack: [],
    toolViews: new Map(),
    reviewNotesByProjectId: {},
    reviewDelivery: undefined,
    reviewDraft: undefined,
    documents: new Map(),
    activeSessionId: target?.id ?? next.activeSessionId,
    ...initialDrafts(),
    composerRoleId: target?.agentProfileId ?? "",
    composerMode: initialMode(next, target),
    ...viewEnvironment(next, target),
    ...(viewRuntime(next, target) ?? {
      selectedCli: next.selectedCli,
      selectedModel: next.selectedModel,
      selectedEffort: next.selectedEffort,
    }),
    collaborationMode: "default",
    annotationDelivery: undefined,
    unifiedAnnotations: [],
    browserAnnotationMode: false,
    browserAnnotationExit: false,
    browserAnnotations: [],
  };
}
