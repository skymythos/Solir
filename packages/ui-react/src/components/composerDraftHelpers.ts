import type { FollowUpQueueMode, StreamBlock } from "@solir/protocol";
import type { IntentDispatcher } from "@solir/stave";
import {
  readFileAsDataUrl,
  registerAttachmentPreview,
  resolvePastedFilename,
} from "./composerPaste";

export const COMPOSER_MIN_HEIGHT_PX = 44;
export const COMPOSER_MAX_HEIGHT_PX = 200;

export interface ComposerSubmitTarget {
  readonly activeSessionId: string;
  readonly selectedCli: string;
  readonly selectedModel: string;
  readonly selectedEffort: string;
  readonly attachments: readonly string[];
  readonly mountedSkills: readonly string[];
  readonly mountedMcps: readonly string[];
  readonly isStreaming: boolean;
  readonly followUpQueueMode: FollowUpQueueMode;
}

export function syncTextareaHeight(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = "auto";
  const next = Math.min(Math.max(el.scrollHeight, COMPOSER_MIN_HEIGHT_PX), COMPOSER_MAX_HEIGHT_PX);
  el.style.height = `${next}px`;
}

export function uploadComposerFiles(
  files: readonly File[],
  dispatch: IntentDispatcher["dispatch"]
): void {
  const now = Date.now();
  files.forEach((file, idx) => {
    const filename = resolvePastedFilename(file, idx, now);
    readFileAsDataUrl(file, (dataUrl, contentBase64) => {
      if (!contentBase64) return;
      registerAttachmentPreview(filename, dataUrl);
      void dispatch({ kind: "composer.uploadAttachment", filename, contentBase64 });
    });
  });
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

export function resolveEffectiveFollowUpMode(
  defaultMode: FollowUpQueueMode,
  invert: boolean
): FollowUpQueueMode {
  if (!invert) return defaultMode;
  if (defaultMode === "steer") return "queue";
  return "steer";
}

export function tryDirectSlashSubmit(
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
  if (trimmed.startsWith("/plan ")) {
    void dispatch({ kind: "composer.setCollaborationMode", mode: "plan" });
    return { handled: false, remainingPrompt: trimmed.slice(6).trim() };
  }
  return { handled: false, remainingPrompt: trimmed };
}

export function dispatchComposerSubmit(
  dispatch: IntentDispatcher["dispatch"],
  st: ComposerSubmitTarget,
  trimmed: string,
  invertFollowUp: boolean
): void {
  const slashResult = tryDirectSlashSubmit(trimmed, st.activeSessionId, dispatch);
  if (slashResult.handled) return;
  const promptText = slashResult.remainingPrompt;
  if (!promptText && st.attachments.length === 0) return;

  const idempotencyKey = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  if (st.isStreaming) {
    if (!st.activeSessionId || !promptText) return;
    const mode = resolveEffectiveFollowUpMode(st.followUpQueueMode, invertFollowUp);
    if (mode === "queue") {
      void dispatch({
        kind: "session.queueUpsert",
        sessionId: st.activeSessionId,
        mutation: "enqueue",
        prompt: promptText,
        model: st.selectedModel,
        effort: st.selectedEffort,
      });
      return;
    }
    void dispatch({
      kind: "session.steer",
      sessionId: st.activeSessionId,
      prompt: promptText,
      idempotencyKey,
    });
    return;
  }

  void dispatch({
    kind: "chat.send",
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

export interface PromptHistoryStep {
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
