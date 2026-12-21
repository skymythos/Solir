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
      if (!s.isStreaming || s.composerMode === "coordinate") return "";
      const run = s.sessions.find((session) => session.id === s.activeSessionId)?.latestRun;
      if (
        !run ||
        !["accepted", "running", "waiting_approval"].includes(run.status) ||
        run.toolId !== s.selectedCli
      )
        return "";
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

export function useComposerTransfer(dispatch: IntentDispatcher["dispatch"], viewKey: string) {
  const [isDragging, setIsDragging] = useState(false);

  return {
    isDragging,
    onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const files = extractClipboardFiles(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      void uploadComposerFiles(files, dispatch, viewKey);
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
  const [dismissedDraft, setDismissedDraft] = useState<string | null>(null);
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [savedDraft, setSavedDraft] = useState("");
  return {
    draft,
    setDraft: (text: string) => void dispatch({ kind: "composer.edit", viewKey, text }),
    dismissedDraft,
    setDismissedDraft,
    historyIndex,
    setHistoryIndex,
    savedDraft,
    setSavedDraft,
  };
}

export type SessionDraftStore = ReturnType<typeof useSessionDraftStore>;
