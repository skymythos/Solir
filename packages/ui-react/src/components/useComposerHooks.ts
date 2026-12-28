import { canReceiveFollowUp } from "@solir/stave";
import {
  MAX_REFERENCES,
  PASTE_THRESHOLD,
  MAX_REFERENCE_LENGTH,
  type ComposerReference,
} from "@solir/stave";
import { extractTrailingMention } from "./composerMentionItems";
import { useState, type ClipboardEvent, type DragEvent } from "react";
import type { IntentDispatcher } from "@solir/stave";
import { useSlice, useDispatch } from "../primitives/StaveContext";
import { extractClipboardFiles, uploadComposerFiles } from "./composerPaste";
import { hasFileTransfer } from "./composerDraftHelpers";

const EMPTY_BLOCK_IDS: readonly string[] = Object.freeze([]);

export function useComposerSlices() {
  return {
    activeSessionId: useSlice((s) => s.activeSessionId),
    activeProjectId: useSlice((s) => s.activeProjectId),
    selectedCli: useSlice((s) => s.selectedCli),
    selectedModel: useSlice((s) => s.selectedModel),
    selectedEffort: useSlice((s) => s.selectedEffort),
    attachments: useSlice((s) => s.composerAttachments),
    mountedSkills: useSlice((s) => s.composerMountedSkills),
    mountedMcps: useSlice((s) => s.composerMountedMcps),
    skills: useSlice((s) => s.skills),
    mcps: useSlice((s) => s.mcpServers),
    files: useSlice((s) => s.files),
    followUpRunId: useSlice((s) => {
      if (!s.isStreaming || s.composerMode === "coordinate" || s.composerMode === "propose")
        return "";
      const run = s.sessions.find((session) => session.id === s.activeSessionId)?.latestRun;
      if (!run || !canReceiveFollowUp(run.status) || run.toolId !== s.selectedCli) return "";
      return run.runId;
    }),
    isStreaming: useSlice((s) => s.isStreaming),
    sending: useSlice((s) => s.composerSending || Boolean(s.composerReview)),
    composerQuote: useSlice((s) => s.composerQuote),
    viewKey: useSlice((s) => s.sessionViewKey),
    blockIds: useSlice((s) => s.blockIdsBySession[s.activeSessionId] ?? EMPTY_BLOCK_IDS),
  };
}

export type ComposerSlices = ReturnType<typeof useComposerSlices>;

export function useComposerTransfer(
  dispatch: IntentDispatcher["dispatch"],
  viewKey: string,
  ds: SessionDraftStore
) {
  const [isDragging, setIsDragging] = useState(false);

  return {
    isDragging,
    onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const files = extractClipboardFiles(event.clipboardData);
      if (files.length) {
        event.preventDefault();
        void uploadComposerFiles(files, dispatch, viewKey);
        return;
      }
      const text = event.clipboardData.getData?.("text/plain") ?? "";
      if (
        text.length < PASTE_THRESHOLD ||
        text.length > MAX_REFERENCE_LENGTH ||
        !text.trim() ||
        ds.references.length >= MAX_REFERENCES
      )
        return;
      event.preventDefault();
      const editor = event.currentTarget;
      const draft = ds.draft.slice(0, editor.selectionStart) + ds.draft.slice(editor.selectionEnd);
      ds.commit(
        [...ds.references, { id: crypto.randomUUID(), kind: "paste", label: "", text }],
        draft
      );
      ds.setHistoryIndex(null);
    },
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      if (!hasFileTransfer(event.dataTransfer)) return;
      event.preventDefault();
      if (!isDragging) setIsDragging(true);
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setIsDragging(false);
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      setIsDragging(false);
      const files = extractClipboardFiles(event.dataTransfer);
      if (files.length === 0) return;
      event.preventDefault();
      void uploadComposerFiles(files, dispatch, viewKey);
    },
  };
}

export function useSessionDraftStore(viewKey: string) {
  const dispatch = useDispatch();
  const draft = useSlice((s) => s.composerDraft);
  const nonce = useSlice((s) => s.composerDraftNonce);
  const references = useSlice((s) => s.composerReferences);
  const [selection, setSelection] = useState<{ draft: string; caret: number } | null>(null);
  function commit(next: readonly ComposerReference[], text?: string) {
    setSelection(null);
    void dispatch({ kind: "composer.references", viewKey, nonce, references: next, text });
  }
  const [dismissedAt, setDismissedAt] = useState<number>();
  const dismissed = dismissedAt === nonce;
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [savedDraft, setSavedDraft] = useState("");
  return {
    draft,
    references,
    commit,
    setSelection,
    mention() {
      if (dismissed) return null;
      if (selection?.draft === draft) return extractTrailingMention(draft, selection.caret);
      return extractTrailingMention(draft);
    },
    setDraft: (text: string) => void dispatch({ kind: "composer.edit", viewKey, text }),
    dismissed,
    dismiss: () => setDismissedAt(nonce),
    historyIndex,
    setHistoryIndex,
    savedDraft,
    setSavedDraft,
  };
}

export type SessionDraftStore = ReturnType<typeof useSessionDraftStore>;
