import { useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import type { MCPServerInfo, SkillInfo } from "@solir/protocol";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Textarea } from "./ui/primitives";
import { ComposerContextStrip } from "./ComposerContextStrip";
import { AttachmentPills } from "./ComposerControls";
import { ComposerToolbar } from "./ComposerDockChrome";
import { ComposerQuoteBar } from "./ComposerQuoteBar";
import { extractClipboardFiles, readFileAsBase64, resolvePastedFilename } from "./composerPaste";
import {
  ComposerSlashMenu,
  extractTrailingSlashQuery,
  filterSlashItems,
  handleSlashNavKey,
  MountedCapabilityPills,
  stripTrailingSlashToken,
  type SlashItem,
} from "./ComposerSlashMenu";

function resolveSlashQuery(
  inlineQuery: string | null,
  dismissedDraft: string | null,
  draft: string
) {
  if (inlineQuery !== null && dismissedDraft !== draft) return inlineQuery;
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

function resolveToggleKind(kind: SlashItem["kind"]): "composer.toggleSkill" | "composer.toggleMcp" {
  if (kind === "skill") return "composer.toggleSkill";
  return "composer.toggleMcp";
}

function uploadPastedFiles(files: readonly File[], dispatch: ReturnType<typeof useDispatch>): void {
  const now = Date.now();
  files.forEach((file, idx) => {
    const filename = resolvePastedFilename(file, idx, now);
    readFileAsBase64(file, (contentBase64) => {
      if (!contentBase64) return;
      void dispatch({ kind: "composer.uploadAttachment", filename, contentBase64 });
    });
  });
}

function useComposerController(initialDraft: string) {
  const dispatch = useDispatch();
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const selectedCli = useSlice((s) => s.selectedCli);
  const selectedModel = useSlice((s) => s.selectedModel);
  const selectedEffort = useSlice((s) => s.selectedEffort);
  const attachments = useSlice((s) => s.composerAttachments);
  const mountedSkills = useSlice((s) => s.composerMountedSkills);
  const mountedMcps = useSlice((s) => s.composerMountedMcps);
  const skills = useSlice((s) => s.skills);
  const mcps = useSlice((s) => s.mcpServers);
  const isStreaming = useSlice((s) => s.isStreaming);
  const composerQuote = useSlice((s) => s.composerQuote);
  const [draft, setDraft] = useState(initialDraft);
  const [dismissedDraft, setDismissedDraft] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const inlineQuery = extractTrailingSlashQuery(draft);
  const slashQuery = resolveSlashQuery(inlineQuery, dismissedDraft, draft);
  const slashItems = resolveSlashItems(slashQuery, skills, mcps);

  const dismissSlash = () => {
    setDismissedDraft(draft);
  };

  const selectSlashEntry = (entry: SlashItem) => {
    if (inlineQuery !== null) setDraft(stripTrailingSlashToken(draft));
    setDismissedDraft(null);
    setSelectedIndex(0);
    void dispatch({ kind: resolveToggleKind(entry.kind), name: entry.item.name });
  };

  const submitPrompt = () => {
    const trimmed = draft.trim();
    if (!trimmed || isStreaming) return;
    setDraft("");
    setDismissedDraft(null);
    void dispatch({
      kind: "chat.send",
      sessionId: activeSessionId,
      prompt: trimmed,
      cli: selectedCli,
      model: selectedModel,
      effort: selectedEffort,
      attachments,
      mountedSkills,
      mountedMcps,
      idempotencyKey: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    });
  };

  return {
    draft,
    isStreaming,
    slashQuery,
    slashItems,
    selectedIndex,
    dismissSlash,
    selectSlashEntry,
    submitPrompt,
    onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const files = extractClipboardFiles(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      uploadPastedFiles(files, dispatch);
    },
    onDraftChange: (val: string) => {
      setDraft(val);
      setSelectedIndex(0);
    },
    onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (
        slashQuery !== null &&
        handleSlashNavKey({
          key: event.key,
          items: slashItems,
          selectedIndex,
          setSelectedIndex,
          onPick: selectSlashEntry,
          onDismiss: dismissSlash,
        })
      ) {
        return event.preventDefault();
      }
      if (event.key === "Escape" && draft.trim().length === 0 && composerQuote) {
        event.preventDefault();
        void dispatch({ kind: "composer.clearQuote" });
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        submitPrompt();
      }
    },
  };
}

function ComposerDockForm({ initialDraft }: { readonly initialDraft: string }) {
  const { t } = useI18n();
  const c = useComposerController(initialDraft);

  return (
    <div className="pointer-events-none sticky bottom-0 z-20 px-4 pt-2 pb-3 sm:px-6 sm:pb-4">
      <div className="pointer-events-auto mx-auto w-full max-w-[680px]">
        {c.slashQuery !== null && (
          <ComposerSlashMenu
            query={c.slashQuery}
            items={c.slashItems}
            selectedIndex={c.selectedIndex}
            onSelect={c.selectSlashEntry}
            onDismiss={c.dismissSlash}
          />
        )}
        <div className="solir-composer-glass rounded-[22px] transition-shadow">
          <div className="border-b border-foreground/[0.06] px-2 pt-1 pb-0.5">
            <ComposerContextStrip />
          </div>
          <form
            onSubmit={(e: FormEvent<HTMLFormElement>) => {
              e.preventDefault();
              c.submitPrompt();
            }}
            className="space-y-1.5 px-3 pt-2 pb-2.5"
          >
            <ComposerQuoteBar />
            <MountedCapabilityPills />
            <AttachmentPills />
            <label htmlFor="solir-composer-input" className="sr-only">
              {t("composer.placeholder")}
            </label>
            <Textarea
              id="solir-composer-input"
              rows={2}
              value={c.draft}
              onChange={(e) => c.onDraftChange(e.target.value)}
              onKeyDown={c.onKeyDown}
              onPaste={c.onPaste}
              placeholder={t("composer.placeholder")}
              className="max-h-36 min-h-[42px] border-0 bg-transparent px-0.5 py-0.5 text-[14px] shadow-none focus-visible:ring-0"
            />
            <ComposerToolbar
              canSend={c.draft.trim().length > 0 && !c.isStreaming}
              isStreaming={c.isStreaming}
            />
          </form>
        </div>
      </div>
    </div>
  );
}

export function ComposerDock() {
  const composerDraftSeed = useSlice((s) => s.composerDraftSeed);
  const composerDraftNonce = useSlice((s) => s.composerDraftNonce);

  return <ComposerDockForm key={composerDraftNonce} initialDraft={composerDraftSeed} />;
}
