import { useRuntimeConnection } from "./useRuntimeConnection";
import { useState, type KeyboardEvent } from "react";
import type { MCPServerInfo, SkillInfo } from "@solir/protocol";
import type { IntentDispatcher } from "@solir/stave";
import { useSlice, useDispatch, useStaveGraph } from "../primitives/StaveContext";
import {
  extractTrailingMention,
  filterMentionItems,
  handleMentionNavKey,
  replaceTrailingMention,
  type MentionItem,
} from "./ComposerMentionMenu";
import { executeBuiltinSlashCommand } from "./ComposerSlashCommands";
import {
  collectSessionUserPrompts,
  dispatchComposerSubmit,
  stepPromptHistory,
} from "./composerDraftHelpers";
import {
  extractTrailingSlashQuery,
  filterSlashItems,
  handleSlashNavKey,
  stripTrailingSlashToken,
  type SlashItem,
} from "./ComposerSlashMenu";
import {
  useComposerSlices,
  useComposerTransfer,
  useSessionDraftStore,
  type ComposerSlices,
  type SessionDraftStore,
} from "./useComposerHooks";

function resolveActiveQuery<T>(inlineVal: T | null, dismissedDraft: string | null, draft: string) {
  if (inlineVal !== null && dismissedDraft !== draft) return inlineVal;
  return null;
}

function resolveSlashItems(
  slashQuery: string | null,
  skills: readonly SkillInfo[],
  mcps: readonly MCPServerInfo[]
) {
  if (slashQuery === null) return [];
  return filterSlashItems(slashQuery, skills, mcps);
}

function resolveToggleKind(kind: "skill" | "mcp"): "composer.toggleSkill" | "composer.toggleMcp" {
  if (kind === "skill") return "composer.toggleSkill";
  return "composer.toggleMcp";
}

function useComposerPopovers(
  dispatch: IntentDispatcher["dispatch"],
  st: ComposerSlices,
  ds: SessionDraftStore
) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inlineSlash = extractTrailingSlashQuery(ds.draft);
  const slashQuery = resolveActiveQuery(inlineSlash, ds.dismissedDraft, ds.draft);
  const nested = useSlice(
    (s) => s.sessions.find((item) => item.id === s.activeSessionId)?.sideChat
  );
  const slashItems = resolveSlashItems(slashQuery, st.skills, st.mcps).filter(
    (entry) => !nested || entry.kind !== "command" || !["fork", "side"].includes(entry.item.id)
  );
  const inlineMention = extractTrailingMention(ds.draft);
  const activeMention = resolveActiveQuery(inlineMention, ds.dismissedDraft, ds.draft);
  const mentionItems = filterMentionItems(activeMention, st.files, st.skills);
  const dismissPopover = () => ds.setDismissedDraft(ds.draft);

  const selectSlashEntry = (entry: SlashItem) => {
    if (inlineSlash !== null) ds.setDraft(stripTrailingSlashToken(ds.draft));
    ds.setDismissedDraft(null);
    setSelectedIndex(0);
    if (entry.kind === "command") {
      executeBuiltinSlashCommand(entry.item.id, {
        dispatch,
        activeSessionId: st.activeSessionId,
        activeProjectId: st.activeProjectId,
        selectedCli: st.selectedCli,
        selectedModel: st.selectedModel,
        selectedEffort: st.selectedEffort,
        isStreaming: st.isStreaming,
      });
      return;
    }
    void dispatch({ kind: resolveToggleKind(entry.kind), name: entry.item.name });
  };

  const selectMentionEntry = (entry: MentionItem) => {
    ds.setDismissedDraft(null);
    setSelectedIndex(0);
    if (entry.kind === "file") {
      ds.setDraft(replaceTrailingMention(ds.draft, `@${entry.path} `));
      return;
    }
    ds.setDraft(replaceTrailingMention(ds.draft, ""));
    void dispatch({ kind: "composer.toggleSkill", name: entry.item.name });
  };

  const tryPopoverNav = (key: string): boolean => {
    if (slashQuery !== null) {
      return handleSlashNavKey({
        key,
        items: slashItems,
        selectedIndex,
        setSelectedIndex,
        onPick: selectSlashEntry,
        onDismiss: dismissPopover,
      });
    }
    if (activeMention !== null) {
      return handleMentionNavKey({
        key,
        items: mentionItems,
        selectedIndex,
        setSelectedIndex,
        onPick: selectMentionEntry,
        onDismiss: dismissPopover,
      });
    }
    return false;
  };

  return {
    slashQuery,
    slashItems,
    activeMention,
    mentionItems,
    selectedIndex,
    resetIndex: () => setSelectedIndex(0),
    dismissPopover,
    selectSlashEntry,
    selectMentionEntry,
    tryPopoverNav,
  };
}

function shouldClearQuoteOnEscape(key: string, draft: string, hasQuote: boolean): boolean {
  return key === "Escape" && draft.trim().length === 0 && hasQuote;
}

function useBatchScript() {
  const projectId = useSlice((s) => s.activeProjectId);
  const coordinate = useSlice((s) => s.composerMode === "coordinate" && !s.isStreaming);
  const config = useSlice((s) => s.projectConfig);
  if (!coordinate || !projectId || config?.projectId !== projectId) return;
  const script = config.namedScripts.find((s) => s.name === "verify");
  if (!script || (script.trusted && !config.requireQualityGate)) return;
  if (!/^[ -~]{1,140}$/.test(script.command)) return;
  if (config.requireQualityGate) return { ...script, notice: "thread.verifyNativeOnSend" as const };
  return { ...script, notice: "thread.verifyOnSend" as const };
}

export function useComposerController() {
  const dispatch = useDispatch();
  const graph = useStaveGraph();
  const st = useComposerSlices();
  const offline = useSlice((s) => s.runtimeMode === "live" && !s.connected);
  const { connection, connectionRef } = useRuntimeConnection();
  const transfer = useComposerTransfer(dispatch, st.viewKey);
  const ds = useSessionDraftStore(st.viewKey);
  const popovers = useComposerPopovers(dispatch, st, ds);

  const batchScript = useBatchScript();
  const sideCommand = /^\/side\s+/.test(ds.draft.trim());
  const canSend =
    !offline &&
    Boolean(ds.draft.trim()) &&
    (sideCommand || !st.isStreaming || Boolean(st.followUpRunId)) &&
    !st.sending &&
    !connection;
  const submitPrompt = (steer = false) => {
    const trimmed = ds.draft.trim();
    if (!canSend) return;
    if (sideCommand) {
      void dispatch({ kind: "sidechat.open", prompt: trimmed.slice(5).trim() });
      return;
    }
    ds.setDismissedDraft(null);
    ds.setHistoryIndex(null);
    dispatchComposerSubmit(dispatch, st, trimmed, {
      verifyScriptSha256: batchScript?.contentSha256,
      steer,
    });
  };

  const tryHistoryNav = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const step = stepPromptHistory({
      key: event.key,
      selectionStart: event.currentTarget.selectionStart,
      draft: ds.draft,
      history: collectSessionUserPrompts(st.blockIds, graph.getState().blocksById),
      historyIndex: ds.historyIndex,
      savedDraft: ds.savedDraft,
    });
    if (!step) return false;
    if (step.saveDraft !== undefined) ds.setSavedDraft(step.saveDraft);
    ds.setHistoryIndex(step.nextIndex);
    ds.setDraft(step.nextDraft);
    return true;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (popovers.tryPopoverNav(event.key) || tryHistoryNav(event)) return event.preventDefault();
    if (shouldClearQuoteOnEscape(event.key, ds.draft, Boolean(st.composerQuote))) {
      event.preventDefault();
      void dispatch({ kind: "composer.clearQuote" });
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submitPrompt(event.metaKey || event.ctrlKey);
    }
  };

  return {
    batchScript,
    draft: ds.draft,
    attachmentsCount: st.attachments.length,
    isStreaming: st.isStreaming,
    offline,
    canSend,
    connectionRef,
    connection,
    sending: st.sending,
    slashQuery: popovers.slashQuery,
    slashItems: popovers.slashItems,
    activeMention: popovers.activeMention,
    mentionItems: popovers.mentionItems,
    selectedIndex: popovers.selectedIndex,
    isDragging: transfer.isDragging,
    dismissPopover: popovers.dismissPopover,
    selectSlashEntry: popovers.selectSlashEntry,
    selectMentionEntry: popovers.selectMentionEntry,
    submitPrompt,
    onKeyDown,
    onPaste: transfer.onPaste,
    onDragOver: transfer.onDragOver,
    onDragLeave: transfer.onDragLeave,
    onDrop: transfer.onDrop,
    onDraftChange: (val: string) => {
      ds.setDraft(val);
      ds.setHistoryIndex(null);
      popovers.resetIndex();
    },
  };
}
