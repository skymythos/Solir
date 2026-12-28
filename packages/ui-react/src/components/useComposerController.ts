import { useIdeContext } from "./IdeContext";
import { useAgentCommands } from "./useAgentCommands";
import { useI18n } from "../i18n";
import { useRuntimeConnection } from "./useRuntimeConnection";
import { useState, type KeyboardEvent } from "react";
import type { IntentDispatcher } from "@solir/stave";
import { useSlice, useDispatch, useStaveGraph } from "../primitives/StaveContext";
import { sideChatCommand, draftPrompt } from "@solir/stave";
import { useMentionPicker } from "./useMentionPicker";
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

function resolveSlashItems(slashQuery: string | null, st: ComposerSlices, proposal: boolean) {
  if (slashQuery === null) return [];
  if (proposal) return filterSlashItems(slashQuery, st.skills, []);
  return filterSlashItems(slashQuery, st.skills, st.mcps);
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
  const { t } = useI18n();
  const [selectedIndex, setSelectedIndex] = useState(0);
  let slashQuery = extractTrailingSlashQuery(ds.draft);
  const commands = useAgentCommands(ds.draft);
  if (ds.dismissed || commands.unavailable) slashQuery = null;
  const nested = useSlice(
    (s) => s.sessions.find((item) => item.id === s.activeSessionId)?.sideChat
  );
  const proposal = useSlice((s) => s.composerMode === "propose");
  const slashItems = resolveSlashItems(slashQuery, st, proposal).filter((entry) => {
    if (entry.kind !== "command") return true;
    if (!commands.permits(entry.item.id)) return false;
    return !nested || !["fork", "side"].includes(entry.item.id);
  });
  const dismissPopover = ds.dismiss;
  const picker = useMentionPicker(ds, { selectedIndex, setSelectedIndex, dismiss: dismissPopover });

  const selectSlashEntry = (entry: SlashItem) => {
    if (entry.kind === "command" && entry.item.id === "image") {
      ds.setDraft(stripTrailingSlashToken(ds.draft) + t("media.prompt"));
      setSelectedIndex(0);
      return;
    }
    if (slashQuery !== null) ds.setDraft(stripTrailingSlashToken(ds.draft));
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

  const tryPopoverNav = (key: string): boolean => {
    if (proposal && key === "Enter" && slashQuery && !slashItems.length) {
      const token = slashQuery.toLowerCase();
      if (st.mcps.some((m) => m.enabled && m.name.toLowerCase() === token)) return true;
    }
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
    return picker.navigate(key);
  };

  return {
    commands,
    slashQuery,
    slashItems,
    picker,
    selectedIndex,
    resetIndex: () => setSelectedIndex(0),
    dismissPopover,
    selectSlashEntry,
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
  const st = useComposerSlices();
  const offline = useSlice((s) => s.runtimeMode === "live" && !s.connected);
  const { connection, connectionRef } = useRuntimeConnection();
  const ds = useSessionDraftStore(st.viewKey);
  const transfer = useComposerTransfer(dispatch, st.viewKey, ds);
  const popovers = useComposerPopovers(dispatch, st, ds);

  const batchScript = useBatchScript();
  const sideCommand = /^\/side\s+/.test(ds.draft.trim());
  const instructions = useImageInstructions();
  const canSend =
    ![offline, popovers.commands.unavailable, st.sending, connection].some(Boolean) &&
    Boolean(ds.draft.trim() || ds.references.length || (!sideCommand && instructions)) &&
    (sideCommand || !st.isStreaming || Boolean(st.followUpRunId));
  const ide = useIdeContext();
  const submitPrompt = (alternate = false) => {
    const trimmed = [
      draftPrompt(ds.draft.replace(/^\/image\s+/, "Create an image of "), ds.references),
      !sideCommand && instructions,
    ]
      .filter(Boolean)
      .join("\n\n");
    if (!canSend) return;
    if (/^\/goal(?:\s|$)/.test(ds.draft.trim())) {
      void dispatch({ kind: "session.goal", action: "show", sheet: "set" });
      return;
    }
    if (sideCommand) {
      void dispatch({
        kind: "sidechat.open",
        prompt: trimmed.slice(sideChatCommand.length).trim(),
      });
      return;
    }
    ds.setHistoryIndex(null);
    const send = (context: string) =>
      dispatchComposerSubmit(dispatch, st, [trimmed, context].filter(Boolean).join("\n\n"), {
        verifyScriptSha256: batchScript?.contentSha256,
        steer: popovers.commands.shouldSteer(alternate),
      });
    if (!ide.enabled || trimmed === "/compact" || trimmed === "/plan") return send("");
    ide.prepare(send);
  };

  const tryHistoryNav = usePromptHistory(st, ds);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (popovers.tryPopoverNav(event.key) || (!ds.references.length && tryHistoryNav(event)))
      return event.preventDefault();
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
    ide,
    draft: ds.draft,
    attachmentsCount: st.attachments.length,
    isStreaming: st.isStreaming,
    offline,
    canSend,
    unavailable: popovers.commands.unavailable,
    connectionRef,
    connection,
    sending: st.sending,
    slashQuery: popovers.slashQuery,
    slashItems: popovers.slashItems,
    picker: popovers.picker,
    setSelection: ds.setSelection,
    selectedIndex: popovers.selectedIndex,
    isDragging: transfer.isDragging,
    dismissPopover: popovers.dismissPopover,
    selectSlashEntry: popovers.selectSlashEntry,
    submitPrompt,
    onKeyDown,
    onPaste: transfer.onPaste,
    onDragOver: transfer.onDragOver,
    onDragLeave: transfer.onDragLeave,
    onDrop: transfer.onDrop,
    onDraftChange: (val: string, caret: number) => {
      popovers.picker.edit(val, caret);
      ds.setSelection({ draft: val, caret });
      ds.setDraft(val);
      ds.setHistoryIndex(null);
      popovers.resetIndex();
    },
  };
}

function usePromptHistory(st: ComposerSlices, ds: SessionDraftStore) {
  const graph = useStaveGraph();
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

  return tryHistoryNav;
}

function useImageInstructions() {
  return useSlice((state) =>
    state.composerAttachments
      .flatMap((path, index) => {
        const entries = state.pendingAttachments.get(path)?.markup?.marks;
        if (!entries?.length) return [];
        return [
          "Image " +
            (index + 1) +
            "\n" +
            entries.map((mark, i) => "[" + (i + 1) + "] " + mark.text.trim()).join("\n"),
        ];
      })
      .join("\n\n")
  );
}
