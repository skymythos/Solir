import type { StreamBlock } from "@solir/protocol";
import type { IntentDispatcher } from "@solir/stave";

const planPrefix = "/plan ";

interface PromptSelection {
  readonly activeSessionId: string;
  readonly selectedCli: string;
  readonly selectedModel: string;
  readonly selectedEffort: string;
  readonly attachments?: readonly string[];
  readonly mountedSkills?: readonly string[];
  readonly mountedMcps?: readonly string[];
}

interface PromptApproval {
  readonly verifyScriptSha256?: string;
  readonly coordinationRevision?: string;
}

interface ComposerSubmitTarget extends Required<PromptSelection> {
  readonly viewKey?: string;
  readonly isStreaming: boolean;
  readonly followUpRunId?: string;
}

export function collectSessionUserPrompts(
  blockIds: readonly string[],
  blocksById: Readonly<Record<string, StreamBlock>>
): readonly string[] {
  const prompts: string[] = [];
  for (const id of blockIds) {
    const block = blocksById[id];
    if (!block || block.role !== "user" || block.kind !== "text") continue;
    const trimmed = block.content.trim();
    if (trimmed) prompts.push(trimmed);
  }
  return prompts;
}

function tryDirectSlashSubmit(
  trimmed: string,
  activeSessionId: string,
  dispatch: IntentDispatcher["dispatch"]
): { readonly handled: boolean; readonly remainingPrompt: string } {
  if (trimmed === "/compact") {
    if (activeSessionId) {
      void dispatch({ kind: "session.compact", sessionId: activeSessionId });
    }
    return { handled: true, remainingPrompt: "" };
  }
  if (trimmed === "/plan") {
    void dispatch({ kind: "composer.setCollaborationMode", mode: "plan" });
    return { handled: true, remainingPrompt: "" };
  }
  if (trimmed.startsWith(planPrefix)) {
    void dispatch({ kind: "composer.setCollaborationMode", mode: "plan" });
    return { handled: false, remainingPrompt: trimmed.slice(planPrefix.length).trim() };
  }
  return { handled: false, remainingPrompt: trimmed };
}

export function dispatchComposerSubmit(
  dispatch: IntentDispatcher["dispatch"],
  st: ComposerSubmitTarget,
  trimmed: string,
  {
    verifyScriptSha256,
    coordinationRevision,
    steer = false,
  }: PromptApproval & { steer?: boolean } = {}
): void {
  if (st.isStreaming) return dispatchFollowUp(dispatch, st, trimmed, steer);
  const slashResult = tryDirectSlashSubmit(trimmed, st.activeSessionId, dispatch);
  if (slashResult.handled) {
    if (st.viewKey) void dispatch({ kind: "composer.edit", viewKey: st.viewKey, text: "" });
    return;
  }
  const promptText = slashResult.remainingPrompt;
  if (!promptText) return;
  dispatchChatPrompt(dispatch, st, promptText, { verifyScriptSha256, coordinationRevision });
}

export function dispatchChatPrompt(
  dispatch: IntentDispatcher["dispatch"],
  st: PromptSelection,
  promptText: string,
  { verifyScriptSha256, coordinationRevision }: PromptApproval
) {
  const idempotencyKey = crypto.randomUUID();
  void dispatch({
    kind: "chat.send",
    ...(verifyScriptSha256 && { verifyScriptSha256 }),
    ...(coordinationRevision && { coordinationRevision }),
    sessionId: st.activeSessionId,
    prompt: promptText,
    cli: st.selectedCli,
    model: st.selectedModel,
    effort: st.selectedEffort,
    attachments: st.attachments,
    mountedSkills: st.mountedSkills,
    mountedMcps: st.mountedMcps,
    idempotencyKey,
  });
}

interface PromptHistoryStep {
  readonly nextDraft: string;
  readonly nextIndex: number | null;
  readonly saveDraft?: string;
}

function stepHistoryUp(
  history: readonly string[],
  historyIndex: number | null,
  draft: string
): PromptHistoryStep {
  if (historyIndex !== null) {
    const idx = Math.max(0, historyIndex - 1);
    return { nextDraft: history[idx] ?? "", nextIndex: idx };
  }
  const idx = history.length - 1;
  return { nextDraft: history[idx] ?? "", nextIndex: idx, saveDraft: draft };
}

function stepHistoryDown(
  history: readonly string[],
  historyIndex: number,
  savedDraft: string
): PromptHistoryStep {
  if (historyIndex + 1 >= history.length) {
    return { nextDraft: savedDraft, nextIndex: null };
  }
  const idx = historyIndex + 1;
  return { nextDraft: history[idx] ?? "", nextIndex: idx };
}

export function stepPromptHistory(args: {
  readonly key: string;
  readonly selectionStart: number;
  readonly draft: string;
  readonly history: readonly string[];
  readonly historyIndex: number | null;
  readonly savedDraft: string;
}): PromptHistoryStep | null {
  const { key, selectionStart, draft, history, historyIndex, savedDraft } = args;
  if (history.length === 0) return null;
  const canRecallUp = historyIndex !== null || (draft.length === 0 && selectionStart === 0);
  if (key === "ArrowUp" && canRecallUp) {
    return stepHistoryUp(history, historyIndex, draft);
  }
  if (key === "ArrowDown" && historyIndex !== null) {
    return stepHistoryDown(history, historyIndex, savedDraft);
  }
  return null;
}

export function hasFileTransfer(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  if (dataTransfer.files && dataTransfer.files.length > 0) return true;
  if (dataTransfer.types) {
    return Array.from(dataTransfer.types).includes("Files");
  }
  return false;
}

function dispatchFollowUp(
  dispatch: IntentDispatcher["dispatch"],
  st: ComposerSubmitTarget,
  trimmed: string,
  steer: boolean
) {
  if (!st.followUpRunId || !trimmed) return;
  const target = {
    sessionId: st.activeSessionId,
    prompt: trimmed,
    expectedRunId: st.followUpRunId,
    fromComposer: true,
  };
  if (steer && !st.attachments.length) {
    void dispatch({ kind: "session.steer", ...target, idempotencyKey: crypto.randomUUID() });
    return;
  }
  void dispatch({
    kind: "session.queueUpsert",
    ...target,
    mutation: "enqueue",
    itemId: crypto.randomUUID(),
    model: st.selectedModel,
    effort: st.selectedEffort,
  });
  return;
}
