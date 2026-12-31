import type { I18nInstance } from "@solir/i18n";
import type { NativeModules } from "@solir/native-spec";
import {
  SyncDeltaOp,
  turnStatus,
  type SessionSummary,
  type SyncDelta,
  type WorkspaceProject,
} from "@solir/protocol";
import type { StaveState } from "../state/types";
import { currentUserInput } from "../types/projectQuestions";
import { currentSessionApproval, isLocalSession, projectMainSession } from "../types/threadPanel";

type Preference = "important" | "all" | "off";
type Reason = "reply" | "approval" | "error" | "post" | "finished";

export interface ProjectNoticePreferences {
  read(projectId: string): Preference;
  save(projectId: string, value: Preference): void;
}

const key = (id: string) => "project-notifications:" + id;

function preferences(storage: NativeModules["storage"]): ProjectNoticePreferences {
  return {
    read(id) {
      const value = storage.getString(key(id));
      if (value === "all" || value === "off") return value;
      return "important";
    },
    save(id, value) {
      storage.setString(key(id), value);
    },
  };
}

function owner(state: StaveState, row: SessionSummary) {
  if (!row.projectId || row.sideChat || row.clusterId || !isLocalSession(row)) return;
  const project = state.projects.find((p) => p.id === row.projectId);
  if (!project || !isLocalSession(project)) return;
  if (includesSession(project, state, row)) return project;
}

function includesSession(project: WorkspaceProject, state: StaveState, row: SessionSummary) {
  const main = projectMainSession(project, state.sessions);
  if (!main || main.parentSessionId || main.sideChat || !isLocalSession(main)) return false;
  return main.id === row.id || main.id === row.parentSessionId;
}

function reason(state: StaveState, session: SessionSummary): Reason | undefined {
  const run = session.latestRun;
  if (!run?.runId || run.sessionId !== session.id) return;
  if (run.status === turnStatus.failed || run.error) return "error";
  if (run.status === turnStatus.done) return completed(session);
  if (run.status === turnStatus.waitingApproval) return "approval";
  if (run.status === turnStatus.running || run.status === turnStatus.accepted)
    return attention(state, session);
}

function completed(session: SessionSummary) {
  if (session.parentSessionId) return "finished";
  return "post";
}

function attention(state: StaveState, session: SessionSummary) {
  if (session.pendingApproval) return "approval";
  if (currentUserInput(state, session.id)) return "reply";
  if (Object.values(state.approvalsById).some((item) => currentSessionApproval(session, item)))
    return "approval";
}

function message(i18n: I18nInstance, event: Reason) {
  if (event === "error") return i18n.t("web:projectNotices.error");
  if (event === "approval") return i18n.t("web:projectNotices.approval");
  if (event === "reply") return i18n.t("web:projectNotices.reply");
  if (event === "post") return i18n.t("web:projectNotices.post");
  return i18n.t("web:projectNotices.finished");
}

function changedSession(delta: SyncDelta, prev: StaveState, state: StaveState) {
  if (prev.replayPendingByTopic[delta.topic]) return;
  if (delta.op === SyncDeltaOp.TURN_COMPLETED || delta.op === SyncDeltaOp.SESSION_UPDATED)
    return delta.sessionId;
  if (delta.op !== SyncDeltaOp.APPROVAL_UPDATED) return;
  const entry = Object.values(state.approvalsById).find((a) => prev.approvalsById[a.id] !== a);
  if (entry?.status === "pending") return entry.sessionId;
}

function changedReason(prev: StaveState, state: StaveState, current: SessionSummary) {
  const before = prev.sessions.find((s) => s.id === current.id);
  if (
    !before ||
    before.projectId !== current.projectId ||
    before.parentSessionId !== current.parentSessionId
  )
    return;
  const event = reason(state, current);
  if (!event) return;
  if (before.latestRun?.runId !== current.latestRun?.runId) return;
  if (reason(prev, before) !== event) return event;
}

function viewing(state: StaveState, project: WorkspaceProject) {
  return state.activeTab === "chat" && state.activeProjectId === project.id;
}

function incoming(prev: StaveState, state: StaveState, target: SyncDelta | string) {
  if (prev === state || !prev.connected || !state.connected) return;
  let id: string | undefined;
  if (typeof target === "string") id = target;
  else id = changedSession(target, prev, state);
  if (id) return state.sessions.find((s) => s.id === id);
}

export function createProjectNotices(native: NativeModules, visible: () => boolean) {
  const settings = preferences(native.storage);
  function observe(
    prev: StaveState,
    state: StaveState,
    target: SyncDelta | string,
    i18n: I18nInstance
  ) {
    const session = incoming(prev, state, target);
    if (!session) return;
    const project = owner(state, session);
    if (!project || (viewing(state, project) && visible())) return;
    const event = changedReason(prev, state, session);
    if (!event) return;
    const mode = settings.read(project.id);
    if (mode === "off" || (mode !== "all" && event === "finished")) return;
    native.hostUI.notify(project.name, message(i18n, event));
  }
  return { settings, observe };
}
