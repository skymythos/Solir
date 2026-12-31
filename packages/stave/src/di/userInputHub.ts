import { turnStatus, type PendingUserInputPrompt } from "@solir/protocol";
import type { UserInputReplyPayload } from "../clef/client";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import type { StaveState, StaveStoreApi } from "../state/types";
import { currentUserInput } from "../types/projectQuestions";

const finished = new Set<string>([
  turnStatus.done,
  turnStatus.interrupted,
  turnStatus.failed,
  turnStatus.stopped,
]);

function ended(before: StaveState, state: StaveState, id: string) {
  const question = state.pendingUserInputBySession[id];
  if (!question) return true;
  const owner = state.sessions.find((session) => session.id === id);
  if (!owner?.parentSessionId || owner.sideChat) return false;
  if (owner.archived) return true;
  const run = owner.latestRun;
  if (!run || run.sessionId !== id) return false;
  if (run.runId === question.runId) return finished.has(run.status);
  return before.sessions.some((s) => s.id === id && s.latestRun?.runId === question.runId);
}

export class UserInputPromptHub {
  private readonly responders = new Map<string, (reply: UserInputReplyPayload) => Promise<void>>();

  register(
    store: StaveStoreApi,
    prompt: PendingUserInputPrompt,
    respond: (reply: UserInputReplyPayload) => Promise<void>
  ): boolean {
    const state = store.getState();
    const existing = currentUserInput(state, prompt.sessionId);
    if (
      existing &&
      state.sessions.some(
        (item) => item.id === prompt.sessionId && item.parentSessionId && !item.sideChat
      )
    )
      return false;
    this.responders.set(prompt.sessionId, respond);
    store.setState((s) => ({
      pendingUserInputBySession: {
        ...s.pendingUserInputBySession,
        [prompt.sessionId]: prompt,
      },
    }));
    return true;
  }

  async respond(store: StaveStoreApi, intent: ParsedIntentByKind<"portal.respondUserInput">) {
    const { sessionId, requestId, runId, dismissed, answers } = intent;
    const state = store.getState();
    const prompt = currentUserInput(state, sessionId);
    if (!prompt || prompt.requestId !== requestId || prompt.runId !== runId) return;
    if (state.activeSessionId !== sessionId) return;
    const fn = this.responders.get(sessionId);
    if (!fn) return;
    this.responders.delete(sessionId);
    const next = { ...state.pendingUserInputBySession };
    delete next[sessionId];
    store.setState({ pendingUserInputBySession: next });
    await fn({ dismissed, answers });
  }

  reconcile(before: StaveState, store: StaveStoreApi) {
    if (!this.responders.size) return;
    const state = store.getState();
    if (before.sessions === state.sessions) return;
    const closed = [...this.responders.keys()].filter((id) => ended(before, state, id));
    if (!closed.length) return;
    const next = { ...state.pendingUserInputBySession };
    for (const id of closed) {
      this.responders.delete(id);
      delete next[id];
    }
    store.setState({ pendingUserInputBySession: next });
  }

  dispose(): void {
    this.responders.clear();
  }
}
