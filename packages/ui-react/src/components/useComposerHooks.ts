import { useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import type { IntentDispatcher } from "@solir/stave";
import { useSlice } from "../primitives/StaveContext";
import { extractClipboardFiles } from "./composerPaste";
import { hasFileTransfer, uploadComposerFiles } from "./composerDraftHelpers";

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
    isStreaming: useSlice((s) => s.isStreaming),
    followUpQueueMode: useSlice((s) => s.followUpQueueMode),
    composerQuote: useSlice((s) => s.composerQuote),
    composerDraftSeed: useSlice((s) => s.composerDraftSeed),
    composerDraftNonce: useSlice((s) => s.composerDraftNonce),
    blockIds: useSlice((s) => s.blockIdsBySession[s.activeSessionId] ?? EMPTY_BLOCK_IDS),
    blocksById: useSlice((s) => s.blocksById),
  };
}

export type ComposerSlices = ReturnType<typeof useComposerSlices>;

export function useComposerTransfer(dispatch: IntentDispatcher["dispatch"]) {
  const [isDragging, setIsDragging] = useState(false);

  return {
    isDragging,
    onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const files = extractClipboardFiles(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      uploadComposerFiles(files, dispatch);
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
      uploadComposerFiles(files, dispatch);
    },
  };
}

export function useSessionDraftStore(
  activeSessionId: string,
  composerDraftSeed: string,
  composerDraftNonce: number
) {
  const [draftsBySession, setDraftsBySession] = useState<Readonly<Record<string, string>>>(() => {
    if (!composerDraftSeed) return {};
    return { [activeSessionId]: composerDraftSeed };
  });
  const [appliedNonce, setAppliedNonce] = useState(composerDraftNonce);
  const [dismissedDraft, setDismissedDraft] = useState<string | null>(null);
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [savedDraft, setSavedDraft] = useState("");

  if (composerDraftNonce !== appliedNonce) {
    setAppliedNonce(composerDraftNonce);
    setDraftsBySession((prev) => ({ ...prev, [activeSessionId]: composerDraftSeed }));
    setHistoryIndex(null);
    setDismissedDraft(null);
  }

  return {
    draft: draftsBySession[activeSessionId] ?? "",
    setDraft: (next: string) => {
      setDraftsBySession((prev) => ({ ...prev, [activeSessionId]: next }));
    },
    dismissedDraft,
    setDismissedDraft,
    historyIndex,
    setHistoryIndex,
    savedDraft,
    setSavedDraft,
  };
}

export type SessionDraftStore = ReturnType<typeof useSessionDraftStore>;

export function isFollowUpInvertKey(
  event: KeyboardEvent<HTMLTextAreaElement>,
  isStreaming: boolean,
  draft: string
): boolean {
  if (!isStreaming || draft.trim().length === 0) return false;
  if (event.key === "Tab") return true;
  return event.key === "Enter" && event.shiftKey && (event.metaKey || event.ctrlKey);
}
