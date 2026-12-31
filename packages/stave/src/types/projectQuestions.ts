import { turnStatus, type PendingUserInputPrompt, type SessionSummary } from "@solir/protocol";

export interface ProjectQuestions {
  readonly sessions: readonly SessionSummary[];
  readonly pendingUserInputBySession?: Readonly<Record<string, PendingUserInputPrompt>>;
  readonly stopBySession?: Readonly<Record<string, "stopping" | "recheck">>;
}

function requestedBy(prompt: PendingUserInputPrompt, session: SessionSummary) {
  const run = session.latestRun;
  if (!run || !prompt.runId || run.runId !== prompt.runId || run.sessionId !== session.id)
    return false;
  return run.status === turnStatus.running || run.status === turnStatus.accepted;
}

export function liveQuestion(child: SessionSummary, state: ProjectQuestions) {
  const prompt = state.pendingUserInputBySession?.[child.id];
  if (!prompt || prompt.sessionId !== child.id || child.archived || state.stopBySession?.[child.id])
    return;
  if (requestedBy(prompt, child)) return prompt;
}

export function currentUserInput(state: ProjectQuestions, id: string) {
  const prompt = state.pendingUserInputBySession?.[id];
  if (!prompt || prompt.sessionId !== id) return;
  const owner = state.sessions.find((session) => session.id === id);
  if (!owner?.parentSessionId || owner.sideChat) return prompt;
  return liveQuestion(owner, state);
}
