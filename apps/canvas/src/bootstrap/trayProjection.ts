import { approvalStatus, type SessionSummary } from "@solir/protocol";
import type { TrayRecentSession, TrayStatusSnapshot } from "@solir/native-spec";
import type { StaveState } from "@solir/stave";

const recentSessionLimit = 5;

function isEligibleSession(session: SessionSummary): boolean {
  if (session.archived || session.sideChat || session.sshHostId) return false;
  if (session.executionEnv === "remote") return false;
  return session.id.trim().length > 0;
}

function parseSessionTimestamp(updatedAt: string): number {
  const parsed = Date.parse(updatedAt);
  if (Number.isFinite(parsed)) return parsed;
  return 0;
}

function selectRecentSessions(
  sessions: readonly SessionSummary[],
  activeSessionId: string
): readonly SessionSummary[] {
  const ranked = sessions
    .map((session, index) => ({
      session,
      index,
      updatedMs: parseSessionTimestamp(session.updatedAt),
    }))
    .filter((entry) => isEligibleSession(entry.session))
    .toSorted((left, right) => {
      if (right.updatedMs !== left.updatedMs) return right.updatedMs - left.updatedMs;
      return left.index - right.index;
    })
    .map((entry) => entry.session);

  if (ranked.length <= recentSessionLimit) return ranked;
  const top = ranked.slice(0, recentSessionLimit);
  if (!activeSessionId || top.some((session) => session.id === activeSessionId)) return top;
  const active = ranked.find((session) => session.id === activeSessionId);
  if (!active) return top;
  return [
    active,
    ...ranked.filter((session) => session.id !== active.id).slice(0, recentSessionLimit - 1),
  ];
}

function buildProjectNameMap(state: StaveState): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const project of state.projects) {
    if (project.archived) continue;
    const trimmed = project.name.trim();
    if (!trimmed) continue;
    names.set(project.id, trimmed);
  }
  return names;
}

function buildPendingSessionIds(state: StaveState): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const approval of Object.values(state.approvalsById)) {
    if (approval.status !== approvalStatus.pending) continue;
    const sessionId = approval.sessionId.trim();
    if (!sessionId) continue;
    ids.add(sessionId);
  }
  return ids;
}

interface TrayProjectionContext {
  readonly activeSessionId: string;
  readonly streamingBySession: StaveState["streamingBySession"];
  readonly projectNames: ReadonlyMap<string, string>;
  readonly pendingSessionIds: ReadonlySet<string>;
}

function toTrayRecentSession(
  session: SessionSummary,
  context: TrayProjectionContext
): TrayRecentSession {
  const base: TrayRecentSession = {
    sessionId: session.id,
    title: session.title.trim(),
    active: session.id === context.activeSessionId,
    running: Boolean(context.streamingBySession[session.id]),
    pendingApproval: Boolean(session.pendingApproval) || context.pendingSessionIds.has(session.id),
  };
  if (!session.projectId) return base;
  const projectName = context.projectNames.get(session.projectId);
  if (!projectName) return base;
  return { ...base, projectName };
}

export function buildTrayStatusSnapshot(state: StaveState): TrayStatusSnapshot {
  const context: TrayProjectionContext = {
    activeSessionId: state.activeSessionId,
    streamingBySession: state.streamingBySession,
    projectNames: buildProjectNameMap(state),
    pendingSessionIds: buildPendingSessionIds(state),
  };
  const recentSessions = selectRecentSessions(state.sessions, state.activeSessionId).map(
    (session) => toTrayRecentSession(session, context)
  );
  const activeRuns = Object.values(state.streamingBySession).filter(Boolean).length;
  const pendingApprovals = Object.values(state.approvalsById).filter(
    (item) => item.status === approvalStatus.pending
  ).length;
  return { activeRuns, pendingApprovals, recentSessions };
}
